"""Enable WebSocket pg_notify realtime broadcasts on public.booking_activity_logs."""

from django.db import migrations

SQL = r"""
DROP TRIGGER IF EXISTS notify_change ON public.booking_activity_logs;
CREATE TRIGGER notify_change
    AFTER INSERT OR UPDATE OR DELETE ON public.booking_activity_logs
    FOR EACH ROW EXECUTE FUNCTION public.notify_change('id');
"""

REVERSE = r"""
DROP TRIGGER IF EXISTS notify_change ON public.booking_activity_logs;
"""


class Migration(migrations.Migration):
    dependencies = [("core", "0047_admin_revenue_gst")]
    operations = [migrations.RunSQL(SQL, REVERSE)]
