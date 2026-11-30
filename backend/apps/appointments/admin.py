from django.contrib import admin
from .models import Appointment, Service, Report


@admin.register(Service)
class ServiceAdmin(admin.ModelAdmin):
    list_display = ["name", "duration_minutes", "is_active"]
    list_filter = ["is_active"]


@admin.register(Appointment)
class AppointmentAdmin(admin.ModelAdmin):
    list_display = ["patient_name", "servicios", "scheduled_at", "room", "status", "created_at"]
    list_filter = ["status", "services"]
    filter_horizontal = ["services"]
    exclude = ["service"]
    search_fields = ["patient_name", "patient_email", "patient_phone"]
    date_hierarchy = "scheduled_at"

    def get_queryset(self, request):
        return super().get_queryset(request).select_related("service").prefetch_related("services")

    def save_related(self, request, form, formset, change):
        super().save_related(request, form, formset, change)
        # Keep the legacy single-service column in step (rollback safety).
        first = form.instance.services.order_by("id").first()
        if first and form.instance.service_id != first.id:
            form.instance.service = first
            form.instance.save(update_fields=["service"])

    @admin.display(description="Servicios")
    def servicios(self, obj):
        return obj.service_names


@admin.register(Report)
class ReportAdmin(admin.ModelAdmin):
    list_display = ["appointment", "emitted_at", "uploaded_at", "created_at"]
    list_filter = ["emitted_at", "uploaded_at"]
    search_fields = ["appointment__patient_name"]
    raw_id_fields = ["appointment"]
