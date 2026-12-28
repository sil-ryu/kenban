from django.db import models


class PracticeSession(models.Model):
    """One continuous stretch of one activity: a lesson exercise, a quiz, or a song section."""

    INPUT_CHOICES = [
        ("screen", "On-screen keyboard"),
        ("computer-keyboard", "Computer keyboard"),
        ("usb", "USB piano"),
        ("bluetooth", "Bluetooth piano"),
    ]

    started_at = models.DateTimeField(db_index=True)
    duration_sec = models.FloatField()
    activity = models.CharField(max_length=200, db_index=True)
    lesson = models.CharField(max_length=60, blank=True)
    input_source = models.CharField(max_length=20, choices=INPUT_CHOICES, default="screen")
    correct = models.PositiveIntegerField(default=0)
    wrong = models.PositiveIntegerField(default=0)
    extra = models.PositiveIntegerField(default=0, help_text="Notes played that weren't in the song (play-along)")
    notes_played = models.PositiveIntegerField(default=0)
    avg_response_ms = models.FloatField(null=True, blank=True, help_text="Time to find the right key(s)")
    timing_mean_ms = models.FloatField(null=True, blank=True, help_text="Negative = early, positive = late")
    timing_mean_abs_ms = models.FloatField(null=True, blank=True)
    meta = models.JSONField(default=dict, blank=True)
    details = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-started_at"]

    @property
    def label(self) -> str:
        return (self.meta or {}).get("label") or self.activity

    @property
    def accuracy(self):
        attempts = self.correct + self.wrong
        return self.correct / attempts if attempts else None

    def __str__(self) -> str:
        return f"{self.label} on {self.started_at:%Y-%m-%d %H:%M}"


class AIReport(models.Model):
    created_at = models.DateTimeField(auto_now_add=True)
    content = models.TextField()
    model = models.CharField(max_length=100)
    period_days = models.PositiveIntegerField(default=30)
    session_count = models.PositiveIntegerField(default=0)
    summary = models.JSONField(default=dict, blank=True, help_text="The data sent to the model")

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"Report {self.created_at:%Y-%m-%d %H:%M}"
