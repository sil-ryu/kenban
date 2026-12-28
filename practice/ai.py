"""Ask Claude to act as a piano teacher reading the student's practice data."""
import json

from django.conf import settings


class AINotConfigured(Exception):
    pass


class AIError(Exception):
    pass


SYSTEM_PROMPT = """You are a warm, honest piano teacher reviewing a beginner adult student's practice data from the Kenban app.
The student is learning piano mainly to play J-pop (ballads, anime and band songs).

The app's activities:
- key-finder: name a note, student finds it. Accuracy and time-to-find measure keyboard geography.
- exercise:*: five-finger hand-position drills and a first tune (Ode to Joy).
- chord-quiz: playing C, Dm, Em, F, G, Am from their names.
- progression:*: J-pop chord loops (oudou = Royal Road IV-V-iii-vi, komuro = vi-IV-V-I, canon, marusa = Just the Two of Us).
- jam:*: improvising over a backing loop (no right/wrong, only time spent).
- song:*: a MIDI song. "wait" mode pauses until correct keys are pressed (accuracy, time-to-find).
  "play" mode is real-time: timing offsets in ms (negative = early/rushing, positive = late), missed notes, extra wrong notes, and the speed % used.

Rules:
- Base every claim on the numbers given. Never invent data. If there is little data, say so briefly and keep advice simple.
- Compare earlier vs recent numbers to describe real trends. Mention specific notes or chords the student confuses.
- Recommend concrete activities that exist in the app, with settings (hand, speed %, bars to loop) where relevant.
- If a previous report exists, check whether its advice was followed and what changed.
- Sessions on a real piano (usb/bluetooth) matter more than on-screen practice; encourage real-piano practice if it's rare.
- Be encouraging without empty praise. Plain, friendly English, no jargon without a short explanation.

Format in Markdown with exactly these sections:
## How you're doing
## What's improving
## What to work on
## Your plan for the next 7 days
(a short day-by-day list, 10–25 minutes per day)
## Try this today
(one specific thing)
Keep the whole report under 400 words."""


def analyze(summary: dict) -> tuple[str, str]:
    """Return (markdown_report, model_name)."""
    if not settings.ANTHROPIC_API_KEY:
        raise AINotConfigured()
    try:
        import anthropic
    except ImportError as exc:  # pragma: no cover
        raise AIError("The anthropic package isn't installed. Run: pip install -r requirements.txt") from exc

    client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY)
    try:
        message = client.messages.create(
            model=settings.ANTHROPIC_MODEL,
            max_tokens=1500,
            system=SYSTEM_PROMPT,
            messages=[{
                "role": "user",
                "content": "Here is my practice data. Please review my progress.\n\n```json\n"
                + json.dumps(summary, ensure_ascii=False, indent=1)
                + "\n```",
            }],
        )
    except anthropic.AuthenticationError as exc:
        raise AIError("The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in your .env file.") from exc
    except anthropic.NotFoundError as exc:
        raise AIError(f"The model '{settings.ANTHROPIC_MODEL}' wasn't found. Set ANTHROPIC_MODEL in .env to a current model.") from exc
    except anthropic.RateLimitError as exc:
        raise AIError("Too many requests right now. Wait a minute and try again.") from exc
    except anthropic.APIConnectionError as exc:
        raise AIError("Couldn't reach the Anthropic API. Check your internet connection.") from exc
    except anthropic.APIError as exc:
        raise AIError(f"The Anthropic API returned an error: {exc}") from exc

    text = "".join(block.text for block in message.content if getattr(block, "type", "") == "text").strip()
    if not text:
        raise AIError("The model returned an empty report. Try again.")
    return text, settings.ANTHROPIC_MODEL
