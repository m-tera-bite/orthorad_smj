from django.contrib import admin

from .models import ReportShare, ShareEvent


class ShareEventInline(admin.TabularInline):
    model = ShareEvent
    extra = 0
    can_delete = False
    readonly_fields = ["kind", "file_name", "actor_email", "ip_address", "created_at"]
    fields = readonly_fields


@admin.register(ReportShare)
class ReportShareAdmin(admin.ModelAdmin):
    list_display = ["recipient_email", "report", "created_by_email", "created_at", "expires_at", "revoked_at"]
    search_fields = ["recipient_email", "created_by_email", "report__appointment__patient_name"]
    readonly_fields = [f.name for f in ReportShare._meta.fields if f.name != "id"]
    exclude = ["files"]
    inlines = [ShareEventInline]

    def has_add_permission(self, request):
        return False
