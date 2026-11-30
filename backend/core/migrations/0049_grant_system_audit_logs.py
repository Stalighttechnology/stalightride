"""Grant table privileges on public.system_audit_logs for authenticated (RLS-gated) and service_role."""

from django.db import migrations

SQL = r"""
GRANT SELECT, INSERT ON public.system_audit_logs TO authenticated;
GRANT ALL ON public.system_audit_logs TO service_role;
"""

REVERSE = r"""
REVOKE ALL ON public.system_audit_logs FROM authenticated;
REVOKE ALL ON public.system_audit_logs FROM service_role;
"""


class Migration(migrations.Migration):
    dependencies = [("core", "0048_realtime_booking_activity_logs")]
    operations = [migrations.RunSQL(SQL, REVERSE)]
