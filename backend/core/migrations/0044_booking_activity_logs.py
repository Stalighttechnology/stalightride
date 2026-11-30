"""Unified Booking Lifecycle & Visual Activity Log across all 4 booking verticals.

Creates public.booking_activity_logs, triggers on bookings, driver_bookings,
wash_bookings, pool_trips, and pool_requests, backfills historical records,
and exposes admin_get_booking_logs(_kind, _booking_id) for the Admin Console.
"""

from django.db import migrations

SQL = r"""
CREATE TABLE IF NOT EXISTS public.booking_activity_logs (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    seq bigint GENERATED ALWAYS AS IDENTITY,
    booking_kind text NOT NULL CHECK (booking_kind IN ('rental', 'pooling', 'driver', 'wash')),
    booking_id uuid NOT NULL,
    stage text NOT NULL CHECK (stage IN (
        'requested', 'approved', 'payment', 'assigned', 'in_progress',
        'completed', 'cancelled', 'rejected', 'refunded', 'disputed'
    )),
    event_type text NOT NULL,
    title text NOT NULL,
    from_status text,
    to_status text,
    actor_id uuid,
    actor_role text NOT NULL DEFAULT 'system' CHECK (actor_role IN (
        'customer', 'vendor', 'driver', 'cleaner', 'wash_center', 'admin', 'system'
    )),
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_booking_activity_logs_lookup
    ON public.booking_activity_logs (booking_kind, booking_id, created_at ASC);

ALTER TABLE public.booking_activity_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view all booking activity logs" ON public.booking_activity_logs;
CREATE POLICY "Admins can view all booking activity logs"
    ON public.booking_activity_logs
    FOR SELECT
    TO authenticated
    USING (public.has_role(auth.uid(), 'admin'));

DROP POLICY IF EXISTS "Service role full access to booking activity logs" ON public.booking_activity_logs;
CREATE POLICY "Service role full access to booking activity logs"
    ON public.booking_activity_logs
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

GRANT SELECT ON public.booking_activity_logs TO authenticated;
GRANT ALL ON public.booking_activity_logs TO service_role;

CREATE OR REPLACE FUNCTION public._log_booking_activity(
    _kind text,
    _booking_id uuid,
    _stage text,
    _event_type text,
    _title text,
    _from_status text DEFAULT NULL,
    _to_status text DEFAULT NULL,
    _actor_id uuid DEFAULT NULL,
    _actor_role text DEFAULT 'system',
    _metadata jsonb DEFAULT '{}'::jsonb,
    _created_at timestamp with time zone DEFAULT now()
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    INSERT INTO public.booking_activity_logs (
        booking_kind, booking_id, stage, event_type, title,
        from_status, to_status, actor_id, actor_role, metadata, created_at
    ) VALUES (
        _kind, _booking_id, _stage, _event_type, _title,
        _from_status, _to_status, _actor_id, COALESCE(_actor_role, 'system'),
        COALESCE(_metadata, '{}'::jsonb), COALESCE(_created_at, now())
    );
END;
$$;

CREATE OR REPLACE FUNCTION public._resolve_actor_role(_uid uuid, _fallback text DEFAULT 'system')
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF _uid IS NULL THEN
        RETURN COALESCE(_fallback, 'system');
    END IF;
    IF public.has_role(_uid, 'admin') THEN
        RETURN 'admin';
    END IF;
    RETURN COALESCE(_fallback, 'system');
END;
$$;

-- 1. Rental bookings trigger
CREATE OR REPLACE FUNCTION public.trg_log_rental_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public._log_booking_activity(
            'rental', NEW.id, 'requested', 'booking_created',
            'Rental booking requested',
            NULL, NEW.status::text,
            NEW.customer_id, 'customer',
            jsonb_build_object(
                'total_price', NEW.total_price,
                'start_date', NEW.start_date,
                'end_date', NEW.end_date,
                'vehicle_id', NEW.vehicle_id
            ),
            NEW.created_at
        );
        RETURN NEW;
    END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN
        IF NEW.status::text = 'confirmed' THEN
            v_role := public._resolve_actor_role(v_uid, 'vendor');
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'approved', 'host_approved',
                'Host approved rental booking',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.vendor_id), v_role,
                jsonb_build_object('pay_by', NEW.pay_by)
            );
        ELSIF NEW.status::text = 'completed' THEN
            v_role := public._resolve_actor_role(v_uid, 'vendor');
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'completed', 'completed',
                'Rental trip completed',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.vendor_id), v_role,
                jsonb_build_object('provider_earning', NEW.provider_earning)
            );
        ELSIF NEW.status::text = 'cancelled' THEN
            v_role := public._resolve_actor_role(
                COALESCE(v_uid, NEW.cancelled_by),
                CASE WHEN NEW.cancelled_by = NEW.customer_id THEN 'customer'
                     WHEN NEW.cancelled_by = NEW.vendor_id THEN 'vendor'
                     ELSE 'system' END
            );
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'cancelled', 'cancelled',
                'Rental booking cancelled',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.cancelled_by), v_role,
                jsonb_strip_nulls(jsonb_build_object(
                    'reason', NEW.cancellation_reason,
                    'refund_amount', CASE WHEN NEW.refund_amount > 0 THEN NEW.refund_amount ELSE NULL END
                ))
            );
        ELSIF NEW.status::text = 'rejected' THEN
            v_role := public._resolve_actor_role(v_uid, 'vendor');
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'rejected', 'host_rejected',
                'Host rejected rental booking',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.vendor_id), v_role,
                jsonb_strip_nulls(jsonb_build_object('reason', NEW.cancellation_reason))
            );
        END IF;
    END IF;

    IF OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
        IF NEW.payment_status = 'paid' THEN
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'payment', 'payment_captured',
                'Rental payment captured',
                OLD.payment_status, NEW.payment_status,
                NEW.customer_id, CASE WHEN NEW.payment_method = 'wallet' THEN 'customer' ELSE 'system' END,
                jsonb_strip_nulls(jsonb_build_object(
                    'amount', NEW.total_price,
                    'payment_method', NEW.payment_method,
                    'razorpay_payment_id', NEW.razorpay_payment_id,
                    'razorpay_order_id', NEW.razorpay_order_id
                ))
            );
        ELSIF NEW.payment_status IN ('refunded', 'partially_refunded') THEN
            PERFORM public._log_booking_activity(
                'rental', NEW.id, 'refunded', 'refund_processed',
                'Rental refund processed',
                OLD.payment_status, NEW.payment_status,
                v_uid, public._resolve_actor_role(v_uid, 'system'),
                jsonb_strip_nulls(jsonb_build_object(
                    'refund_amount', NEW.refund_amount,
                    'razorpay_payment_id', NEW.razorpay_payment_id
                ))
            );
        END IF;
    END IF;

    IF OLD.pickup_checked_at IS NULL AND NEW.pickup_checked_at IS NOT NULL THEN
        PERFORM public._log_booking_activity(
            'rental', NEW.id, 'in_progress', 'pickup_inspection',
            'Pickup inspection completed & trip started',
            NEW.status::text, 'in_progress',
            COALESCE(v_uid, NEW.vendor_id), public._resolve_actor_role(v_uid, 'vendor'),
            jsonb_strip_nulls(jsonb_build_object(
                'pickup_fuel_pct', NEW.pickup_fuel_pct,
                'pickup_odometer', NEW.pickup_odometer
            ))
        );
    END IF;

    IF OLD.return_checked_at IS NULL AND NEW.return_checked_at IS NOT NULL THEN
        PERFORM public._log_booking_activity(
            'rental', NEW.id, 'in_progress', 'return_inspection',
            'Return inspection submitted',
            'in_progress', NEW.status::text,
            COALESCE(v_uid, NEW.vendor_id), public._resolve_actor_role(v_uid, 'vendor'),
            jsonb_strip_nulls(jsonb_build_object(
                'return_fuel_pct', NEW.return_fuel_pct,
                'return_odometer', NEW.return_odometer
            ))
        );
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_activity_log ON public.bookings;
CREATE TRIGGER trg_bookings_activity_log
    AFTER INSERT OR UPDATE ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.trg_log_rental_booking();

-- 2. Driver bookings trigger
CREATE OR REPLACE FUNCTION public.trg_log_driver_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public._log_booking_activity(
            'driver', NEW.id, 'requested', 'booking_created',
            'Driver hire requested',
            NULL, NEW.status::text,
            NEW.customer_id, 'customer',
            jsonb_build_object(
                'total_price', NEW.total_price,
                'rate_type', NEW.rate_type,
                'start_date', NEW.start_date,
                'end_date', NEW.end_date,
                'driver_id', NEW.driver_id
            ),
            NEW.created_at
        );
        RETURN NEW;
    END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN
        IF NEW.status::text = 'confirmed' THEN
            v_role := public._resolve_actor_role(v_uid, 'driver');
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'approved', 'driver_approved',
                'Driver accepted hire request',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.driver_id), v_role,
                jsonb_build_object('pay_by', NEW.pay_by)
            );
        ELSIF NEW.status::text = 'completed' THEN
            v_role := public._resolve_actor_role(v_uid, 'driver');
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'completed', 'completed',
                'Driver hire completed',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.driver_id), v_role,
                jsonb_build_object('provider_earning', NEW.provider_earning)
            );
        ELSIF NEW.status::text = 'cancelled' THEN
            v_role := public._resolve_actor_role(
                COALESCE(v_uid, NEW.cancelled_by),
                CASE WHEN NEW.cancelled_by = NEW.customer_id THEN 'customer'
                     WHEN NEW.cancelled_by = NEW.driver_id THEN 'driver'
                     ELSE 'system' END
            );
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'cancelled', 'cancelled',
                'Driver hire cancelled',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.cancelled_by), v_role,
                jsonb_strip_nulls(jsonb_build_object(
                    'reason', NEW.cancellation_reason,
                    'refund_amount', CASE WHEN NEW.refund_amount > 0 THEN NEW.refund_amount ELSE NULL END
                ))
            );
        ELSIF NEW.status::text = 'rejected' THEN
            v_role := public._resolve_actor_role(v_uid, 'driver');
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'rejected', 'driver_rejected',
                'Driver declined hire request',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.driver_id), v_role,
                jsonb_strip_nulls(jsonb_build_object('reason', NEW.cancellation_reason))
            );
        END IF;
    END IF;

    IF OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
        IF NEW.payment_status = 'paid' THEN
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'payment', 'payment_captured',
                'Driver hire payment captured',
                OLD.payment_status, NEW.payment_status,
                NEW.customer_id, CASE WHEN NEW.payment_method = 'wallet' THEN 'customer' ELSE 'system' END,
                jsonb_strip_nulls(jsonb_build_object(
                    'amount', NEW.total_price,
                    'payment_method', NEW.payment_method,
                    'razorpay_payment_id', NEW.razorpay_payment_id,
                    'razorpay_order_id', NEW.razorpay_order_id
                ))
            );
        ELSIF NEW.payment_status IN ('refunded', 'partially_refunded') THEN
            PERFORM public._log_booking_activity(
                'driver', NEW.id, 'refunded', 'refund_processed',
                'Driver hire refund processed',
                OLD.payment_status, NEW.payment_status,
                v_uid, public._resolve_actor_role(v_uid, 'system'),
                jsonb_strip_nulls(jsonb_build_object(
                    'refund_amount', NEW.refund_amount,
                    'razorpay_payment_id', NEW.razorpay_payment_id
                ))
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_driver_bookings_activity_log ON public.driver_bookings;
CREATE TRIGGER trg_driver_bookings_activity_log
    AFTER INSERT OR UPDATE ON public.driver_bookings
    FOR EACH ROW EXECUTE FUNCTION public.trg_log_driver_booking();

-- 3. Wash bookings trigger
CREATE OR REPLACE FUNCTION public.trg_log_wash_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public._log_booking_activity(
            'wash', NEW.id, 'requested', 'booking_created',
            'Wash booking requested',
            NULL, NEW.status::text,
            NEW.customer_id, 'customer',
            jsonb_build_object(
                'price', NEW.price,
                'city', NEW.city,
                'slot_date', NEW.slot_date,
                'slot_time', NEW.slot_time
            ),
            NEW.created_at
        );
        RETURN NEW;
    END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN
        IF NEW.status::text = 'confirmed' THEN
            v_role := public._resolve_actor_role(v_uid, 'admin');
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'approved', 'admin_approved',
                'Wash booking approved',
                OLD.status::text, NEW.status::text,
                v_uid, v_role,
                jsonb_strip_nulls(jsonb_build_object('note', NEW.admin_note, 'pay_by', NEW.pay_by))
            );
        ELSIF NEW.status::text = 'completed' THEN
            v_role := public._resolve_actor_role(v_uid, CASE WHEN NEW.assigned_cleaner_id IS NOT NULL THEN 'cleaner' ELSE 'wash_center' END);
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'completed', 'completed',
                'Wash service completed',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.assigned_cleaner_id, NEW.assigned_vendor_id), v_role,
                jsonb_build_object('provider_earning', NEW.provider_earning)
            );
        ELSIF NEW.status::text = 'cancelled' THEN
            v_role := public._resolve_actor_role(
                COALESCE(v_uid, NEW.cancelled_by),
                CASE WHEN NEW.cancelled_by = NEW.customer_id THEN 'customer' ELSE 'system' END
            );
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'cancelled', 'cancelled',
                'Wash booking cancelled',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.cancelled_by), v_role,
                jsonb_strip_nulls(jsonb_build_object(
                    'reason', NEW.cancellation_reason,
                    'refund_amount', CASE WHEN NEW.refund_amount > 0 THEN NEW.refund_amount ELSE NULL END
                ))
            );
        ELSIF NEW.status::text = 'rejected' THEN
            v_role := public._resolve_actor_role(v_uid, 'admin');
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'rejected', 'wash_rejected',
                'Wash booking rejected',
                OLD.status::text, NEW.status::text,
                v_uid, v_role,
                jsonb_strip_nulls(jsonb_build_object('reason', COALESCE(NEW.rejection_reason, NEW.admin_note)))
            );
        END IF;
    END IF;

    IF OLD.assigned_cleaner_id IS DISTINCT FROM NEW.assigned_cleaner_id AND NEW.assigned_cleaner_id IS NOT NULL THEN
        PERFORM public._log_booking_activity(
            'wash', NEW.id, 'assigned', 'cleaner_assigned',
            'Washer partner assigned',
            OLD.progress::text, NEW.progress::text,
            COALESCE(v_uid, NEW.assigned_cleaner_id), public._resolve_actor_role(v_uid, 'cleaner'),
            jsonb_build_object('assigned_cleaner_id', NEW.assigned_cleaner_id)
        );
    END IF;

    IF OLD.assigned_vendor_id IS DISTINCT FROM NEW.assigned_vendor_id AND NEW.assigned_vendor_id IS NOT NULL THEN
        PERFORM public._log_booking_activity(
            'wash', NEW.id, 'assigned', 'wash_center_assigned',
            'Wash center assigned',
            OLD.progress::text, NEW.progress::text,
            COALESCE(v_uid, NEW.assigned_vendor_id), public._resolve_actor_role(v_uid, 'admin'),
            jsonb_build_object('assigned_vendor_id', NEW.assigned_vendor_id)
        );
    END IF;

    IF OLD.progress IS DISTINCT FROM NEW.progress AND NEW.progress::text NOT IN ('requested', 'completed') THEN
        PERFORM public._log_booking_activity(
            'wash', NEW.id,
            CASE WHEN NEW.progress::text = 'accepted' THEN 'assigned' ELSE 'in_progress' END,
            'wash_progress_' || NEW.progress::text,
            'Wash status updated to ' || replace(NEW.progress::text, '_', ' '),
            OLD.progress::text, NEW.progress::text,
            COALESCE(v_uid, NEW.assigned_cleaner_id, NEW.assigned_vendor_id),
            public._resolve_actor_role(v_uid, 'cleaner'),
            '{}'::jsonb
        );
    END IF;

    IF OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
        IF NEW.payment_status = 'paid' THEN
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'payment', 'payment_captured',
                'Wash payment captured',
                OLD.payment_status, NEW.payment_status,
                NEW.customer_id, CASE WHEN NEW.payment_method = 'wallet' THEN 'customer' ELSE 'system' END,
                jsonb_strip_nulls(jsonb_build_object(
                    'amount', NEW.price,
                    'payment_method', NEW.payment_method,
                    'razorpay_payment_id', NEW.razorpay_payment_id,
                    'razorpay_order_id', NEW.razorpay_order_id
                ))
            );
        ELSIF NEW.payment_status IN ('refunded', 'partially_refunded') THEN
            PERFORM public._log_booking_activity(
                'wash', NEW.id, 'refunded', 'refund_processed',
                'Wash refund processed',
                OLD.payment_status, NEW.payment_status,
                v_uid, public._resolve_actor_role(v_uid, 'system'),
                jsonb_strip_nulls(jsonb_build_object(
                    'refund_amount', NEW.refund_amount,
                    'razorpay_payment_id', NEW.razorpay_payment_id
                ))
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_wash_bookings_activity_log ON public.wash_bookings;
CREATE TRIGGER trg_wash_bookings_activity_log
    AFTER INSERT OR UPDATE ON public.wash_bookings
    FOR EACH ROW EXECUTE FUNCTION public.trg_log_wash_booking();

-- 4. Carpooling triggers (pool_trips + pool_requests)
CREATE OR REPLACE FUNCTION public.trg_log_pool_trip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public._log_booking_activity(
            'pooling', NEW.id, 'requested', 'pool_trip_published',
            'Carpool trip published',
            NULL, NEW.status,
            NEW.driver_id, 'driver',
            jsonb_build_object(
                'origin', NEW.origin_label,
                'destination', NEW.dest_label,
                'fare_per_seat', NEW.fare_per_seat,
                'depart_at', NEW.depart_at
            ),
            NEW.created_at
        );
        RETURN NEW;
    END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN
        v_role := public._resolve_actor_role(v_uid, 'driver');
        PERFORM public._log_booking_activity(
            'pooling', NEW.id,
            CASE
                WHEN NEW.status IN ('in_progress', 'started') THEN 'in_progress'
                WHEN NEW.status = 'completed' THEN 'completed'
                WHEN NEW.status = 'cancelled' THEN 'cancelled'
                ELSE 'approved'
            END,
            'pool_trip_' || NEW.status,
            'Carpool trip status changed to ' || NEW.status,
            OLD.status, NEW.status,
            COALESCE(v_uid, NEW.driver_id), v_role,
            '{}'::jsonb
        );
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pool_trips_activity_log ON public.pool_trips;
CREATE TRIGGER trg_pool_trips_activity_log
    AFTER INSERT OR UPDATE ON public.pool_trips
    FOR EACH ROW EXECUTE FUNCTION public.trg_log_pool_trip();

CREATE OR REPLACE FUNCTION public.trg_log_pool_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid uuid := auth.uid();
    v_role text;
BEGIN
    IF TG_OP = 'INSERT' THEN
        PERFORM public._log_booking_activity(
            'pooling', NEW.trip_id, 'requested', 'pool_seat_requested',
            'Passenger requested ' || NEW.seats || ' seat(s)',
            NULL, NEW.status::text,
            NEW.passenger_id, 'customer',
            jsonb_build_object(
                'request_id', NEW.id,
                'seats', NEW.seats,
                'fare_total', NEW.fare_total,
                'pickup', NEW.pickup_label,
                'drop', NEW.drop_label
            ),
            NEW.created_at
        );
        RETURN NEW;
    END IF;

    IF OLD.status IS DISTINCT FROM NEW.status THEN
        IF NEW.status::text = 'confirmed' THEN
            v_role := public._resolve_actor_role(v_uid, 'driver');
            PERFORM public._log_booking_activity(
                'pooling', NEW.trip_id, 'approved', 'pool_request_approved',
                'Driver approved passenger seat request',
                OLD.status::text, NEW.status::text,
                v_uid, v_role,
                jsonb_build_object('request_id', NEW.id, 'passenger_id', NEW.passenger_id, 'seats', NEW.seats)
            );
        ELSIF NEW.status::text = 'rejected' THEN
            v_role := public._resolve_actor_role(v_uid, 'driver');
            PERFORM public._log_booking_activity(
                'pooling', NEW.trip_id, 'rejected', 'pool_request_rejected',
                'Driver declined passenger seat request',
                OLD.status::text, NEW.status::text,
                v_uid, v_role,
                jsonb_strip_nulls(jsonb_build_object('request_id', NEW.id, 'reason', NEW.cancellation_reason))
            );
        ELSIF NEW.status::text = 'cancelled' THEN
            v_role := public._resolve_actor_role(COALESCE(v_uid, NEW.cancelled_by), 'customer');
            PERFORM public._log_booking_activity(
                'pooling', NEW.trip_id, 'cancelled', 'pool_request_cancelled',
                'Passenger seat request cancelled',
                OLD.status::text, NEW.status::text,
                COALESCE(v_uid, NEW.cancelled_by, NEW.passenger_id), v_role,
                jsonb_strip_nulls(jsonb_build_object('request_id', NEW.id, 'reason', NEW.cancellation_reason))
            );
        ELSIF NEW.status::text = 'completed' THEN
            PERFORM public._log_booking_activity(
                'pooling', NEW.trip_id, 'completed', 'pool_request_completed',
                'Passenger carpool ride completed',
                OLD.status::text, NEW.status::text,
                v_uid, public._resolve_actor_role(v_uid, 'driver'),
                jsonb_build_object('request_id', NEW.id, 'passenger_id', NEW.passenger_id)
            );
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pool_requests_activity_log ON public.pool_requests;
CREATE TRIGGER trg_pool_requests_activity_log
    AFTER INSERT OR UPDATE ON public.pool_requests
    FOR EACH ROW EXECUTE FUNCTION public.trg_log_pool_request();

-- 5. Backfill existing records (idempotent)
INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'rental', b.id, 'requested', 'booking_created', 'Rental booking requested', 'pending', b.customer_id, 'customer',
       jsonb_build_object('total_price', b.total_price, 'start_date', b.start_date, 'end_date', b.end_date), b.created_at
FROM public.bookings b
WHERE NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.event_type = 'booking_created');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'rental', b.id, 'approved', 'host_approved', 'Host approved rental booking', 'pending', 'confirmed', b.vendor_id, 'vendor', b.confirmed_at
FROM public.bookings b
WHERE b.confirmed_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.event_type = 'host_approved');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'rental', b.id, 'payment', 'payment_captured', 'Rental payment captured', 'unpaid', b.payment_status, b.customer_id, 'system',
       jsonb_strip_nulls(jsonb_build_object('amount', b.total_price, 'payment_method', b.payment_method, 'razorpay_payment_id', b.razorpay_payment_id)), b.paid_at
FROM public.bookings b
WHERE b.paid_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.event_type = 'payment_captured');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'rental', b.id, 'in_progress', 'pickup_inspection', 'Pickup inspection completed & trip started', 'confirmed', 'in_progress', b.vendor_id, 'vendor', b.pickup_checked_at
FROM public.bookings b
WHERE b.pickup_checked_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.event_type = 'pickup_inspection');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'rental', b.id,
       CASE WHEN b.status::text = 'rejected' THEN 'rejected' ELSE 'cancelled' END,
       CASE WHEN b.status::text = 'rejected' THEN 'host_rejected' ELSE 'cancelled' END,
       CASE WHEN b.status::text = 'rejected' THEN 'Host rejected rental booking' ELSE 'Rental booking cancelled' END,
       'pending', b.status::text, b.cancelled_by, 'system',
       jsonb_strip_nulls(jsonb_build_object('reason', b.cancellation_reason, 'refund_amount', CASE WHEN b.refund_amount > 0 THEN b.refund_amount ELSE NULL END)),
       COALESCE(b.cancelled_at, b.updated_at)
FROM public.bookings b
WHERE b.status::text IN ('cancelled', 'rejected')
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.stage IN ('cancelled', 'rejected'));

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'rental', b.id, 'completed', 'completed', 'Rental trip completed', 'confirmed', 'completed', b.vendor_id, 'vendor', COALESCE(b.return_checked_at, b.updated_at)
FROM public.bookings b
WHERE b.status::text = 'completed'
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'rental' AND l.booking_id = b.id AND l.event_type = 'completed');

-- Backfill driver_bookings
INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'driver', d.id, 'requested', 'booking_created', 'Driver hire requested', 'pending', d.customer_id, 'customer',
       jsonb_build_object('total_price', d.total_price, 'rate_type', d.rate_type), d.created_at
FROM public.driver_bookings d
WHERE NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'driver' AND l.booking_id = d.id AND l.event_type = 'booking_created');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'driver', d.id, 'approved', 'driver_approved', 'Driver accepted hire request', 'pending', 'confirmed', d.driver_id, 'driver', d.confirmed_at
FROM public.driver_bookings d
WHERE d.confirmed_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'driver' AND l.booking_id = d.id AND l.event_type = 'driver_approved');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'driver', d.id, 'payment', 'payment_captured', 'Driver hire payment captured', 'unpaid', d.payment_status, d.customer_id, 'system',
       jsonb_strip_nulls(jsonb_build_object('amount', d.total_price, 'payment_method', d.payment_method, 'razorpay_payment_id', d.razorpay_payment_id)), d.paid_at
FROM public.driver_bookings d
WHERE d.paid_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'driver' AND l.booking_id = d.id AND l.event_type = 'payment_captured');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'driver', d.id, 'completed', 'completed', 'Driver hire completed', 'confirmed', 'completed', d.driver_id, 'driver', d.updated_at
FROM public.driver_bookings d
WHERE d.status::text = 'completed'
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'driver' AND l.booking_id = d.id AND l.event_type = 'completed');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'driver', d.id,
       CASE WHEN d.status::text = 'rejected' THEN 'rejected' ELSE 'cancelled' END,
       CASE WHEN d.status::text = 'rejected' THEN 'driver_rejected' ELSE 'cancelled' END,
       CASE WHEN d.status::text = 'rejected' THEN 'Driver declined hire request' ELSE 'Driver hire cancelled' END,
       'pending', d.status::text, d.cancelled_by, 'system',
       jsonb_strip_nulls(jsonb_build_object('reason', d.cancellation_reason)), COALESCE(d.cancelled_at, d.updated_at)
FROM public.driver_bookings d
WHERE d.status::text IN ('cancelled', 'rejected')
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'driver' AND l.booking_id = d.id AND l.stage IN ('cancelled', 'rejected'));

-- Backfill wash_bookings
INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'wash', w.id, 'requested', 'booking_created', 'Wash booking requested', 'pending', w.customer_id, 'customer',
       jsonb_build_object('price', w.price, 'city', w.city, 'slot_date', w.slot_date), w.created_at
FROM public.wash_bookings w
WHERE NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'wash' AND l.booking_id = w.id AND l.event_type = 'booking_created');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'wash', w.id, 'payment', 'payment_captured', 'Wash payment captured', 'unpaid', w.payment_status, w.customer_id, 'system',
       jsonb_strip_nulls(jsonb_build_object('amount', w.price, 'payment_method', w.payment_method, 'razorpay_payment_id', w.razorpay_payment_id)), w.paid_at
FROM public.wash_bookings w
WHERE w.paid_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'wash' AND l.booking_id = w.id AND l.event_type = 'payment_captured');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'wash', w.id, 'assigned', 'cleaner_assigned', 'Washer partner assigned', 'requested', w.progress::text, w.assigned_cleaner_id, 'cleaner',
       jsonb_build_object('assigned_cleaner_id', w.assigned_cleaner_id), w.updated_at
FROM public.wash_bookings w
WHERE w.assigned_cleaner_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'wash' AND l.booking_id = w.id AND l.event_type = 'cleaner_assigned');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, created_at)
SELECT 'wash', w.id, 'completed', 'completed', 'Wash service completed', 'confirmed', 'completed', COALESCE(w.assigned_cleaner_id, w.assigned_vendor_id), 'cleaner',
       COALESCE(w.completed_at, w.updated_at)
FROM public.wash_bookings w
WHERE w.status::text = 'completed'
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'wash' AND l.booking_id = w.id AND l.event_type = 'completed');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, from_status, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'wash', w.id,
       CASE WHEN w.status::text = 'rejected' THEN 'rejected' ELSE 'cancelled' END,
       CASE WHEN w.status::text = 'rejected' THEN 'wash_rejected' ELSE 'cancelled' END,
       CASE WHEN w.status::text = 'rejected' THEN 'Wash booking rejected' ELSE 'Wash booking cancelled' END,
       'pending', w.status::text, w.cancelled_by, 'system',
       jsonb_strip_nulls(jsonb_build_object('reason', COALESCE(w.cancellation_reason, w.rejection_reason))), COALESCE(w.cancelled_at, w.updated_at)
FROM public.wash_bookings w
WHERE w.status::text IN ('cancelled', 'rejected')
  AND NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'wash' AND l.booking_id = w.id AND l.stage IN ('cancelled', 'rejected'));

-- Backfill pool_trips & pool_requests
INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'pooling', p.id, 'requested', 'pool_trip_published', 'Carpool trip published', p.status, p.driver_id, 'driver',
       jsonb_build_object('origin', p.origin_label, 'destination', p.dest_label, 'fare_per_seat', p.fare_per_seat), p.created_at
FROM public.pool_trips p
WHERE NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'pooling' AND l.booking_id = p.id AND l.event_type = 'pool_trip_published');

INSERT INTO public.booking_activity_logs (booking_kind, booking_id, stage, event_type, title, to_status, actor_id, actor_role, metadata, created_at)
SELECT 'pooling', r.trip_id, 'requested', 'pool_seat_requested', 'Passenger requested ' || r.seats || ' seat(s)', r.status::text, r.passenger_id, 'customer',
       jsonb_build_object('request_id', r.id, 'seats', r.seats, 'fare_total', r.fare_total), r.created_at
FROM public.pool_requests r
WHERE NOT EXISTS (SELECT 1 FROM public.booking_activity_logs l WHERE l.booking_kind = 'pooling' AND l.booking_id = r.trip_id AND l.metadata->>'request_id' = r.id::text);

-- 6. Admin RPC to fetch booking summary + enriched chronological logs
CREATE OR REPLACE FUNCTION public.admin_get_booking_logs(_kind text, _booking_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_summary jsonb;
    v_logs jsonb;
    v_target_id uuid := _booking_id;
BEGIN
    IF NOT public.has_role(auth.uid(), 'admin') THEN
        RAISE EXCEPTION 'Only admins can inspect booking logs';
    END IF;

    IF _kind = 'rental' THEN
        SELECT jsonb_build_object(
            'id', b.id,
            'kind', 'rental',
            'title', COALESCE(v.title, 'Self-drive Vehicle'),
            'status', b.status::text,
            'payment_status', b.payment_status,
            'amount', b.total_price,
            'created_at', b.created_at,
            'scheduled_time', b.start_date::text || ' → ' || b.end_date::text,
            'customer_id', b.customer_id,
            'customer_name', COALESCE(cp.full_name, 'Customer'),
            'customer_phone', cp.phone,
            'provider_id', b.vendor_id,
            'provider_name', COALESCE(vp.full_name, ven.business_name, 'Host'),
            'provider_role', 'Host / Vendor'
        ) INTO v_summary
        FROM public.bookings b
        LEFT JOIN public.vehicles v ON v.id = b.vehicle_id
        LEFT JOIN public.profiles cp ON cp.id = b.customer_id
        LEFT JOIN public.profiles vp ON vp.id = b.vendor_id
        LEFT JOIN public.vendors ven ON ven.id = b.vendor_id
        WHERE b.id = _booking_id;

    ELSIF _kind = 'driver' THEN
        SELECT jsonb_build_object(
            'id', d.id,
            'kind', 'driver',
            'title', 'Driver: ' || COALESCE(dr.full_name, 'Chauffeur'),
            'status', d.status::text,
            'payment_status', d.payment_status,
            'amount', d.total_price,
            'created_at', d.created_at,
            'scheduled_time', d.start_date::text,
            'customer_id', d.customer_id,
            'customer_name', COALESCE(cp.full_name, 'Customer'),
            'customer_phone', cp.phone,
            'provider_id', d.driver_id,
            'provider_name', COALESCE(dr.full_name, dp.full_name, 'Driver'),
            'provider_role', 'Driver'
        ) INTO v_summary
        FROM public.driver_bookings d
        LEFT JOIN public.drivers dr ON dr.id = d.driver_id
        LEFT JOIN public.profiles cp ON cp.id = d.customer_id
        LEFT JOIN public.profiles dp ON dp.id = d.driver_id
        WHERE d.id = _booking_id;

    ELSIF _kind = 'wash' THEN
        SELECT jsonb_build_object(
            'id', w.id,
            'kind', 'wash',
            'title', 'Wash: ' || COALESCE(s.name, 'Doorstep Wash'),
            'status', w.status::text,
            'progress', w.progress::text,
            'payment_status', w.payment_status,
            'amount', w.price,
            'created_at', w.created_at,
            'scheduled_time', w.slot_date::text || ' ' || left(w.slot_time::text, 5),
            'customer_id', w.customer_id,
            'customer_name', COALESCE(cp.full_name, 'Customer'),
            'customer_phone', cp.phone,
            'provider_id', COALESCE(w.assigned_cleaner_id, w.assigned_vendor_id),
            'provider_name', COALESCE(cl.full_name, vp.full_name, 'Unassigned'),
            'provider_role', CASE WHEN w.assigned_cleaner_id IS NOT NULL THEN 'Washer Partner' ELSE 'Wash Center' END
        ) INTO v_summary
        FROM public.wash_bookings w
        LEFT JOIN public.wash_services s ON s.id = w.service_id
        LEFT JOIN public.profiles cp ON cp.id = w.customer_id
        LEFT JOIN public.cleaners cl ON cl.id = w.assigned_cleaner_id
        LEFT JOIN public.profiles vp ON vp.id = w.assigned_vendor_id
        WHERE w.id = _booking_id;

    ELSIF _kind = 'pooling' THEN
        SELECT COALESCE(
            (SELECT p.id FROM public.pool_trips p WHERE p.id = _booking_id),
            (SELECT r.trip_id FROM public.pool_requests r WHERE r.id = _booking_id)
        ) INTO v_target_id;

        SELECT jsonb_build_object(
            'id', p.id,
            'kind', 'pooling',
            'title', 'Carpool: ' || p.origin_label || ' → ' || p.dest_label,
            'status', p.status,
            'payment_status', 'n/a',
            'amount', p.fare_per_seat,
            'created_at', p.created_at,
            'scheduled_time', p.depart_at::text,
            'customer_id', p.driver_id,
            'customer_name', COALESCE(dp.full_name, 'Trip Driver'),
            'customer_phone', dp.phone,
            'provider_id', p.driver_id,
            'provider_name', COALESCE(dp.full_name, 'Driver'),
            'provider_role', 'Carpool Driver'
        ) INTO v_summary
        FROM public.pool_trips p
        LEFT JOIN public.profiles dp ON dp.id = p.driver_id
        WHERE p.id = v_target_id;
    ELSE
        RAISE EXCEPTION 'Unknown booking kind: %', _kind;
    END IF;

    IF v_summary IS NULL THEN
        RAISE EXCEPTION 'Booking not found';
    END IF;

    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', l.id,
            'booking_kind', l.booking_kind,
            'booking_id', l.booking_id,
            'stage', l.stage,
            'event_type', l.event_type,
            'title', l.title,
            'from_status', l.from_status,
            'to_status', l.to_status,
            'actor_id', l.actor_id,
            'actor_role', l.actor_role,
            'actor_name', COALESCE(ap.full_name,
                CASE l.actor_role
                    WHEN 'system' THEN 'System / Razorpay'
                    WHEN 'admin' THEN 'Admin'
                    ELSE initcap(replace(l.actor_role, '_', ' '))
                END
            ),
            'metadata', l.metadata,
            'created_at', l.created_at
        ) ORDER BY l.created_at ASC, l.seq ASC
    ), '[]'::jsonb)
    INTO v_logs
    FROM public.booking_activity_logs l
    LEFT JOIN public.profiles ap ON ap.id = l.actor_id
    WHERE l.booking_kind = _kind AND l.booking_id = v_target_id;

    RETURN jsonb_build_object(
        'summary', v_summary,
        'logs', v_logs
    );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_booking_logs(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_booking_logs(text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_booking_logs(text, uuid) TO service_role;
"""

REVERSE = r"""
DROP FUNCTION IF EXISTS public.admin_get_booking_logs(text, uuid);
DROP TRIGGER IF EXISTS trg_pool_requests_activity_log ON public.pool_requests;
DROP FUNCTION IF EXISTS public.trg_log_pool_request();
DROP TRIGGER IF EXISTS trg_pool_trips_activity_log ON public.pool_trips;
DROP FUNCTION IF EXISTS public.trg_log_pool_trip();
DROP TRIGGER IF EXISTS trg_wash_bookings_activity_log ON public.wash_bookings;
DROP FUNCTION IF EXISTS public.trg_log_wash_booking();
DROP TRIGGER IF EXISTS trg_driver_bookings_activity_log ON public.driver_bookings;
DROP FUNCTION IF EXISTS public.trg_log_driver_booking();
DROP TRIGGER IF EXISTS trg_bookings_activity_log ON public.bookings;
DROP FUNCTION IF EXISTS public.trg_log_rental_booking();
DROP FUNCTION IF EXISTS public._resolve_actor_role(uuid, text);
DROP FUNCTION IF EXISTS public._log_booking_activity(text, uuid, text, text, text, text, text, uuid, text, jsonb, timestamp with time zone);
DROP TABLE IF EXISTS public.booking_activity_logs;
"""


class Migration(migrations.Migration):
    dependencies = [("core", "0043_driver_booked_ranges")]
    operations = [migrations.RunSQL(SQL, REVERSE)]
