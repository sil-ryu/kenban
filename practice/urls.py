from django.urls import path

from . import views

urlpatterns = [
    path("", views.index, name="index"),
    path("api/sessions/", views.sessions, name="sessions"),
    path("api/stats/", views.stats, name="stats"),
    path("api/analyze/", views.analyze, name="analyze"),
    path("api/reports/", views.reports, name="reports"),
]
