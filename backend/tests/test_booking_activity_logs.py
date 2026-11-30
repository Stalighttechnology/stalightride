import uuid
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from django.contrib.auth import get_user_model
from django.db import connection
from rest_framework.test import APIClient

User = get_user_model()
IST = ZoneInfo("Asia/Kolkata")
pytestmark = pytest.mark.django_db


def q(sql, params=None):
    with connection.cursor() as c:
        c.execute(sql, params)
        return c.fetchall() if c.description else None


def day(offset):
    return (datetime.now(IST) + timedelta(days=offset)).date().isoformat()


def client_for(user):
    c = APIClient()
    res = c.post("/api/auth/signin/", {"email": user.email, "password": "secret123"}, format="json")
    token = res.json()["session"]["access_token"]
    c.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
    return c


@pytest.fixture
def env(db):
    class E:
        pass

    e = E()
    e.host = User.objects.create_user("log_host@example.com", "secret123", full_name="Log Host")
    e.cust = User.objects.create_user("log_cust@example.com", "secret123", full_name="Log Customer")
    e.driver = User.objects.create_user("log_driver@example.com", "secret123", full_name="Log Driver")
    e.cleaner = User.objects.create_user("log_cleaner@example.com", "secret123", full_name="Log Cleaner")
    e.admin = User.objects.create_user("log_admin@example.com", "secret123", full_name="Log Admin")

    q("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'admin')", [e.admin.id])
    q("UPDATE public.profiles SET dl_status = 'approved', dl_expiry = '2035-01-01' WHERE id = %s", [e.cust.id])

    q("INSERT INTO public.vendors (id, business_name) VALUES (%s, 'Log Vendor')", [e.host.id])
    q("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'vendor') ON CONFLICT DO NOTHING", [e.host.id])

    e.vehicle_id = uuid.uuid4()
    q(
        """INSERT INTO public.vehicles (id, vendor_id, title, category, brand, model, year, city, price_daily, status, verification_status)
           VALUES (%s, %s, 'Swift Dzire', 'car', 'Maruti', 'Swift', 2024, 'Bangalore', 2000, 'active', 'approved')""",
        [e.vehicle_id, e.host.id],
    )

    q(
        """INSERT INTO public.drivers (id, full_name, phone, city, daily_rate)
           VALUES (%s, 'Log Driver', '9999999991', 'Bangalore', 1500)""",
        [e.driver.id],
    )
    q("SELECT set_config('request.jwt.claim.sub', %s, true)", [str(e.admin.id)])
    q("UPDATE public.drivers SET verification_status = 'approved', status = 'active' WHERE id = %s", [e.driver.id])
    q("SELECT set_config('request.jwt.claim.sub', '', true)")

    q(
        """INSERT INTO public.cleaners (id, full_name, city, phone, verification_status, available)
           VALUES (%s, 'Log Cleaner', 'Bangalore', '9999999999', 'approved', true)""",
        [e.cleaner.id],
    )

    e.wash_service_id = uuid.uuid4()
    q(
        """INSERT INTO public.wash_services (id, name, vehicle_category, price, duration_minutes, active)
           VALUES (%s, 'Foam Wash', 'car', 500, 45, true)""",
        [e.wash_service_id],
    )

    return e


def test_rental_lifecycle_and_admin_rpc(env):
    booking_id = uuid.uuid4()
    q(
        """INSERT INTO public.bookings (id, vehicle_id, vendor_id, customer_id, start_date, end_date, base_price, total_price, status, payment_status)
           VALUES (%s, %s, %s, %s, %s, %s, 2000, 2000, 'pending', 'unpaid')""",
        [booking_id, env.vehicle_id, env.host.id, env.cust.id, day(2), day(3)],
    )
    q("UPDATE public.bookings SET status = 'confirmed', confirmed_at = now() WHERE id = %s", [booking_id])
    q(
        "UPDATE public.bookings SET payment_status = 'paid', payment_method = 'razorpay', razorpay_payment_id = 'pay_123', paid_at = now() WHERE id = %s",
        [booking_id],
    )
    q("UPDATE public.bookings SET status = 'completed' WHERE id = %s", [booking_id])

    stages = [
        r[0]
        for r in q(
            "SELECT stage FROM public.booking_activity_logs WHERE booking_kind = 'rental' AND booking_id = %s ORDER BY created_at ASC, seq ASC",
            [booking_id],
        )
    ]
    assert stages == ["requested", "approved", "payment", "completed"]

    # Non-admin cannot call admin_get_booking_logs
    cust_client = client_for(env.cust)
    res_forbidden = cust_client.post("/api/rpc/admin_get_booking_logs/", {"_kind": "rental", "_booking_id": str(booking_id)}, format="json")
    assert res_forbidden.status_code in (400, 403)

    # Admin receives summary + enriched logs
    admin_client = client_for(env.admin)
    res = admin_client.post("/api/rpc/admin_get_booking_logs/", {"_kind": "rental", "_booking_id": str(booking_id)}, format="json")
    assert res.status_code == 200
    payload = res.json()["data"]
    assert payload["summary"]["id"] == str(booking_id)
    assert payload["summary"]["kind"] == "rental"
    assert payload["summary"]["customer_name"] == "Log Customer"
    assert [l["stage"] for l in payload["logs"]] == ["requested", "approved", "payment", "completed"]

    # Admin revenue aggregates includes commission + GST fields
    agg_res = admin_client.post("/api/rpc/admin_revenue_aggregates/", {}, format="json")
    assert agg_res.status_code == 200
    agg = agg_res.json()["data"]
    for key in ("commission_total", "service_fee_total", "gst_collected", "commission_gst", "total_gst"):
        assert key in agg


def test_driver_wash_and_pooling_lifecycle_logs(env):
    # 1. Driver
    driver_booking_id = uuid.uuid4()
    q(
        """INSERT INTO public.driver_bookings (id, driver_id, customer_id, rate_type, start_date, end_date, total_price, status, payment_status)
           VALUES (%s, %s, %s, 'daily', %s, %s, 1500, 'pending', 'unpaid')""",
        [driver_booking_id, env.driver.id, env.cust.id, day(2), day(2)],
    )
    q("UPDATE public.driver_bookings SET status = 'confirmed' WHERE id = %s", [driver_booking_id])
    q("UPDATE public.driver_bookings SET payment_status = 'paid', payment_method = 'wallet' WHERE id = %s", [driver_booking_id])
    q("UPDATE public.driver_bookings SET status = 'cancelled', cancelled_by = %s, cancellation_reason = 'Plan changed', refund_amount = 1500 WHERE id = %s", [env.cust.id, driver_booking_id])
    q("UPDATE public.driver_bookings SET payment_status = 'refunded' WHERE id = %s", [driver_booking_id])

    driver_stages = [
        r[0]
        for r in q(
            "SELECT stage FROM public.booking_activity_logs WHERE booking_kind = 'driver' AND booking_id = %s ORDER BY created_at ASC, seq ASC",
            [driver_booking_id],
        )
    ]
    assert driver_stages == ["requested", "approved", "payment", "cancelled", "refunded"]

    # 2. Wash
    wash_id = uuid.uuid4()
    q(
        """INSERT INTO public.wash_bookings (id, customer_id, service_id, city, address, lat, lng, slot_date, slot_time, price, status, payment_status)
           VALUES (%s, %s, %s, 'Bangalore', 'MG Road', 12.9716, 77.5946, %s, '10:00:00', 500, 'pending', 'unpaid')""",
        [wash_id, env.cust.id, env.wash_service_id, day(1)],
    )
    q("UPDATE public.wash_bookings SET status = 'confirmed' WHERE id = %s", [wash_id])
    q("UPDATE public.wash_bookings SET payment_status = 'paid' WHERE id = %s", [wash_id])
    q("UPDATE public.wash_bookings SET assigned_cleaner_id = %s, progress = 'assigned' WHERE id = %s", [env.cleaner.id, wash_id])
    q("UPDATE public.wash_bookings SET progress = 'started', before_photos = ARRAY['before.jpg'] WHERE id = %s", [wash_id])
    q("UPDATE public.wash_bookings SET status = 'completed', progress = 'completed', after_photos = ARRAY['after.jpg'] WHERE id = %s", [wash_id])

    wash_stages = [
        r[0]
        for r in q(
            "SELECT stage FROM public.booking_activity_logs WHERE booking_kind = 'wash' AND booking_id = %s ORDER BY created_at ASC, seq ASC",
            [wash_id],
        )
    ]
    assert "requested" in wash_stages
    assert "approved" in wash_stages
    assert "payment" in wash_stages
    assert "assigned" in wash_stages
    assert wash_stages[-1] == "completed"

    # 3. Carpooling (trip + request)
    trip_id = uuid.uuid4()
    q(
        """INSERT INTO public.pool_trips (id, driver_id, vehicle_label, origin_label, origin_lat, origin_lng, dest_label, dest_lat, dest_lng, depart_at, seats_total, seats_available, fare_per_seat, status)
           VALUES (%s, %s, 'Swift', 'Koramangala', 12.93, 77.62, 'Airport', 13.19, 77.70, now() + interval '1 day', 3, 3, 400, 'open')""",
        [trip_id, env.driver.id],
    )
    req_id = uuid.uuid4()
    q(
        """INSERT INTO public.pool_requests (id, trip_id, passenger_id, pickup_label, pickup_lat, pickup_lng, drop_label, drop_lat, drop_lng, seats, fare_total, status)
           VALUES (%s, %s, %s, 'Koramangala', 12.93, 77.62, 'Airport', 13.19, 77.70, 1, 400, 'pending')""",
        [req_id, trip_id, env.cust.id],
    )
    q("UPDATE public.pool_requests SET status = 'confirmed' WHERE id = %s", [req_id])

    pool_events = [
        r[0]
        for r in q(
            "SELECT event_type FROM public.booking_activity_logs WHERE booking_kind = 'pooling' AND booking_id = %s ORDER BY created_at ASC, seq ASC",
            [trip_id],
        )
    ]
    assert pool_events == ["pool_trip_published", "pool_seat_requested", "pool_request_approved"]
