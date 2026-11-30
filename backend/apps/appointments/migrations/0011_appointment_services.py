import django.db.models.deletion
from django.db import migrations, models


def copy_service_to_services(apps, schema_editor):
    """Every existing appointment keeps its one service, now as the first
    (and only) entry of the new `services` list. Includes soft-deleted rows,
    so restoring one later still shows its service."""
    Appointment = apps.get_model("appointments", "Appointment")
    Through = Appointment.services.through
    rows = [
        Through(appointment_id=appt_id, service_id=service_id)
        for appt_id, service_id in Appointment._base_manager.filter(
            service__isnull=False
        ).values_list("id", "service_id")
    ]
    Through.objects.bulk_create(rows, ignore_conflicts=True)


class Migration(migrations.Migration):
    dependencies = [
        ("appointments", "0010_reportfile_status_alter_reportfile_file"),
    ]

    operations = [
        # Legacy column becomes optional and gives up the `appointments`
        # reverse name to the new many-to-many field. The column itself is
        # untouched, so this is safe to roll back.
        migrations.AlterField(
            model_name="appointment",
            name="service",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.PROTECT,
                related_name="+",
                to="appointments.service",
            ),
        ),
        migrations.AddField(
            model_name="appointment",
            name="services",
            field=models.ManyToManyField(
                related_name="appointments", to="appointments.service"
            ),
        ),
        migrations.RunPython(copy_service_to_services, migrations.RunPython.noop),
    ]
