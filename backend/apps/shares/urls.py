from django.urls import path

from .views import (
    PublicShareCodeView,
    PublicShareFileLinkView,
    PublicShareVerifyView,
    PublicShareView,
    ReportShareFilesView,
    ReportShareListCreateView,
    ReportShareRevokeView,
)

# Mounted at /api/shares/ (staff + partner clinics, authenticated)
urlpatterns = [
    path("", ReportShareListCreateView.as_view(), name="share-list"),
    path("<int:pk>/files/", ReportShareFilesView.as_view(), name="share-files"),
    path("<int:pk>/revoke/", ReportShareRevokeView.as_view(), name="share-revoke"),
]

# Mounted at /api/shared/ (the outside recipient, no account)
public_urlpatterns = [
    path("<str:token>/", PublicShareView.as_view(), name="shared-detail"),
    path("<str:token>/code/", PublicShareCodeView.as_view(), name="shared-code"),
    path("<str:token>/verify/", PublicShareVerifyView.as_view(), name="shared-verify"),
    path(
        "<str:token>/files/<int:file_id>/link/",
        PublicShareFileLinkView.as_view(),
        name="shared-file-link",
    ),
]
