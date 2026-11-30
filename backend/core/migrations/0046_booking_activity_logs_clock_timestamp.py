"""Use clock_timestamp() for booking_activity_logs so every event records exact time."""

from django.db import migrations

SQL = r"""
ALTER TABLE public.booking_activity_logs
    ALTER COLUMN created_at SET DEFAULT clock_timestamp();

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
    _created_at timestamp with time zone DEFAULT NULL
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
        COALESCE(_metadata, '{}'::jsonb), COALESCE(_created_at, clock_timestamp())
    );
END;
$$;
"""

REVERSE = r"""
ALTER TABLE public.booking_activity_logs
    ALTER COLUMN created_at SET DEFAULT now();
"""


class Migration(migrations.Migration):
    dependencies = [("core", "0045_booking_activity_logs")]
    operations = [migrations.RunSQL(SQL, REVERSE)]
