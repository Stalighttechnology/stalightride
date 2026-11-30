"""Expose commission and GST aggregates in admin_revenue_aggregates and admin_get_booking_logs."""

from django.db import migrations

SQL = r"""
CREATE OR REPLACE FUNCTION public.admin_revenue_aggregates() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_rental_vol numeric; v_driver_vol numeric; v_wash_vol numeric; v_pool_vol numeric;
  v_rev numeric; v_comm numeric; v_service_fee numeric;
  v_gst numeric; v_comm_gst numeric;
  v_payouts numeric; v_refunds numeric;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Admins only';
  END IF;

  -- Rental volume excludes refundable security deposits
  SELECT COALESCE(SUM(total_price - COALESCE(security_deposit, 0)), 0) INTO v_rental_vol FROM public.bookings
   WHERE payment_status = 'paid' OR status = 'completed';

  SELECT COALESCE(SUM(total_price), 0) INTO v_driver_vol FROM public.driver_bookings
   WHERE payment_status = 'paid' OR status = 'completed';

  SELECT COALESCE(SUM(price), 0) INTO v_wash_vol FROM public.wash_bookings
   WHERE payment_status = 'paid' OR status = 'completed';

  -- Pool fares are settled with the driver in cash/UPI: volume only, no platform cut.
  SELECT COALESCE(SUM(pt.fare_per_seat * pr.seats), 0) INTO v_pool_vol
    FROM public.pool_requests pr JOIN public.pool_trips pt ON pr.trip_id = pt.id
   WHERE pr.status IN ('confirmed', 'completed');

  -- Platform net revenue, commission, service fee, and GST totals
  SELECT
    COALESCE(SUM(commission_amount + service_fee - COALESCE(discount, 0)), 0),
    COALESCE(SUM(commission_amount), 0),
    COALESCE(SUM(service_fee), 0),
    COALESCE(SUM(gst_amount), 0),
    COALESCE(SUM(commission_gst), 0)
  INTO v_rev, v_comm, v_service_fee, v_gst, v_comm_gst
  FROM (
    SELECT commission_amount, service_fee, gst_amount, commission_gst, discount FROM public.bookings
     WHERE payment_status IN ('paid', 'partially_refunded')
    UNION ALL
    SELECT commission_amount, service_fee, gst_amount, commission_gst, discount FROM public.driver_bookings
     WHERE payment_status IN ('paid', 'partially_refunded')
    UNION ALL
    SELECT commission_amount, service_fee, gst_amount, commission_gst, COALESCE(discount, 0) AS discount FROM public.wash_bookings
     WHERE payment_status IN ('paid', 'partially_refunded')
  ) kept;

  SELECT COALESCE(SUM(amount), 0) INTO v_payouts FROM public.withdrawals WHERE status = 'paid';

  SELECT COALESCE((SELECT SUM(refund_amount) FROM public.bookings WHERE refund_amount > 0), 0)
       + COALESCE((SELECT SUM(refund_amount) FROM public.driver_bookings WHERE refund_amount > 0), 0)
       + COALESCE((SELECT SUM(refund_amount) FROM public.wash_bookings WHERE refund_amount > 0), 0)
    INTO v_refunds;

  RETURN jsonb_build_object(
    'gmv', v_rental_vol + v_driver_vol + v_wash_vol + v_pool_vol,
    'platform_revenue', round(v_rev, 2),
    'commission_total', round(v_comm, 2),
    'service_fee_total', round(v_service_fee, 2),
    'gst_collected', round(v_gst, 2),
    'commission_gst', round(v_comm_gst, 2),
    'total_gst', round(v_gst + v_comm_gst, 2),
    'provider_payouts', v_payouts,
    'refunds', v_refunds,
    'rentals_volume', v_rental_vol,
    'driver_volume', v_driver_vol,
    'wash_volume', v_wash_vol,
    'pool_volume', v_pool_vol
  );
END;
$$;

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
            'commission_amount', b.commission_amount,
            'service_fee', b.service_fee,
            'gst_amount', b.gst_amount,
            'commission_gst', b.commission_gst,
            'provider_earning', b.provider_earning,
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
            'commission_amount', d.commission_amount,
            'service_fee', d.service_fee,
            'gst_amount', d.gst_amount,
            'commission_gst', d.commission_gst,
            'provider_earning', d.provider_earning,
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
            'commission_amount', w.commission_amount,
            'service_fee', w.service_fee,
            'gst_amount', w.gst_amount,
            'commission_gst', w.commission_gst,
            'provider_earning', w.provider_earning,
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
            'commission_amount', 0,
            'service_fee', 0,
            'gst_amount', 0,
            'commission_gst', 0,
            'provider_earning', p.fare_per_seat,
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
"""

REVERSE = r"""
SELECT 1;
"""


class Migration(migrations.Migration):
    dependencies = [("core", "0045_booking_activity_logs_clock_timestamp")]
    operations = [migrations.RunSQL(SQL, REVERSE)]
