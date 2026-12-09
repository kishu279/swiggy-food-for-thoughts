import { useState, type FormEvent } from "react";
import {
  FEEDBACK_TAGS,
  type FeedbackDto,
  type FeedbackTag,
} from "@campus-drop/shared";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { TextArea } from "../../components/Fields.js";
import { Icon } from "../../components/Icon.js";
import { Sheet } from "../../components/Sheet.js";
import { ApiClientError, submitOrderFeedback } from "../../lib/api.js";
import { friendlyMessage, toFriendlyError } from "../../lib/errors.js";

const TAG_LABELS: Record<FeedbackTag, string> = {
  ON_TIME: "On time",
  LATE: "Delayed",
  WRONG_ITEMS: "Wrong items",
  HUB_CROWDED: "Hub crowded",
  QR_PROBLEM: "QR issue",
  OTHER: "Other",
};

export function FeedbackSection({
  orderId,
  submitted,
  onSubmitted,
}: {
  orderId: string;
  submitted: FeedbackDto | null;
  onSubmitted: (feedback: FeedbackDto) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState<number>(5);
  const [tag, setTag] = useState<FeedbackTag | undefined>(undefined);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alreadyRated, setAlreadyRated] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const saved = await submitOrderFeedback({
        orderId,
        rating,
        ...(tag !== undefined ? { tag } : {}),
        ...(note.trim().length > 0 ? { note: note.trim() } : {}),
      });
      onSubmitted(saved);
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "FEEDBACK_EXISTS") {
        setAlreadyRated(true);
        setError(friendlyMessage("FEEDBACK_EXISTS"));
      } else {
        setError(toFriendlyError(err));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Card className="cd-stack">
        <div className="cd-row-between" style={{ flexWrap: "wrap" }}>
          <div className="cd-stack-sm" style={{ gap: "4px" }}>
            <h2>Picked up</h2>
            <p className="cd-muted">
              {submitted
                ? "Thank you for sharing feedback on this pickup."
                : alreadyRated
                  ? "Your rating for this pickup is saved."
                  : "Tell us how the pickup went to help improve hub timing."}
            </p>
          </div>
          {!submitted && !alreadyRated ? (
            <Button onClick={() => setOpen(true)}>
              <Icon name="star" size={16} />
              <span>Rate your pickup</span>
            </Button>
          ) : null}
        </div>

        {submitted ? (
          <div className="cd-stack-sm" style={{ gap: "4px" }}>
            <div>
              <strong>Rating:</strong> {submitted.rating}/5
              {submitted.tag ? ` · ${TAG_LABELS[submitted.tag]}` : ""}
            </div>
            {submitted.note ? (
              <p className="cd-muted">{submitted.note}</p>
            ) : null}
          </div>
        ) : null}
      </Card>

      <Sheet
        open={open}
        title="Rate your pickup"
        onClose={() => setOpen(false)}
      >
        {submitted ? (
          <div className="cd-stack">
            <Banner tone="success" title="Thank you">
              We recorded your {submitted.rating}/5 rating for this pickup.
            </Banner>
            <div className="cd-stack-sm" style={{ gap: "4px" }}>
              {submitted.tag ? (
                <div>
                  <strong>Highlight:</strong> {TAG_LABELS[submitted.tag]}
                </div>
              ) : null}
              {submitted.note ? (
                <p className="cd-muted">{submitted.note}</p>
              ) : null}
            </div>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        ) : (
          <form className="cd-stack" onSubmit={(e) => void handleSubmit(e)}>
            {error ? <Banner tone="warning">{error}</Banner> : null}

            <div className="cd-field">
              <span className="cd-label" id="feedback-rating-label">
                Overall rating
              </span>
              <div
                className="cd-rating-group"
                role="radiogroup"
                aria-labelledby="feedback-rating-label"
              >
                {[1, 2, 3, 4, 5].map((score) => (
                  <button
                    key={score}
                    type="button"
                    role="radio"
                    aria-checked={rating === score}
                    aria-label={`${score} out of 5`}
                    className="cd-rating-option"
                    onClick={() => setRating(score)}
                  >
                    {score}
                  </button>
                ))}
              </div>
            </div>

            <div className="cd-field">
              <span className="cd-label">Optional tag</span>
              <div className="cd-rating-group">
                {FEEDBACK_TAGS.map((option) => {
                  const pressed = tag === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={pressed}
                      className="cd-tag-chip"
                      onClick={() => setTag(pressed ? undefined : option)}
                    >
                      {TAG_LABELS[option]}
                    </button>
                  );
                })}
              </div>
            </div>

            <TextArea
              label="Optional note"
              value={note}
              maxLength={280}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Share anything that stood out at pickup…"
              hint={`${note.length}/280 characters`}
            />

            <div className="cd-row-between">
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Close
              </Button>
              <Button
                type="submit"
                loading={submitting}
                disabled={alreadyRated}
              >
                {submitting ? "Sending…" : "Submit rating"}
              </Button>
            </div>
          </form>
        )}
      </Sheet>
    </>
  );
}
