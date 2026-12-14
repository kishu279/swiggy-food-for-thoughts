import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import type { DemoRole } from "@campus-drop/shared";
import { homePathForRole, useSession } from "../../app/session.js";
import { Banner } from "../../components/Banner.js";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { Input } from "../../components/Fields.js";
import { Icon, type IconName } from "../../components/Icon.js";
import { fetchHealth } from "../../lib/api.js";
import { toFriendlyError } from "../../lib/errors.js";

const ROLE_OPTIONS: ReadonlyArray<{
  role: DemoRole;
  title: string;
  description: string;
  icon: IconName;
}> = [
  {
    role: "student",
    title: "Student",
    description:
      "Order food to a campus hub, pick a window, and track live group delivery.",
    icon: "user",
  },
  {
    role: "rider",
    title: "Delivery partner",
    description: "See assigned campus groups and mark arrival at each hub.",
    icon: "bike",
  },
  {
    role: "hub",
    title: "Hub staff",
    description:
      "Mark orders ready for pickup and verify student pickup QR passes.",
    icon: "shield",
  },
];

export function LoginPage() {
  const { signIn } = useSession();
  const navigate = useNavigate();
  const [selectedRole, setSelectedRole] = useState<DemoRole>("student");
  const [studentId, setStudentId] = useState("stu-1");
  const [riderId, setRiderId] = useState("rider-1");
  const [staffCode, setStaffCode] = useState("");
  const [staffCodeRequired, setStaffCodeRequired] = useState(false);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [staffCodeError, setStaffCodeError] = useState<string | undefined>(
    undefined,
  );
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetchHealth(controller.signal)
      .then((h) => {
        if (!controller.signal.aborted) {
          setStaffCodeRequired(Boolean(h.staffCodeRequired));
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFieldError(undefined);
    setStaffCodeError(undefined);
    setSubmitError(null);

    if (selectedRole === "student" && studentId.trim().length === 0) {
      setFieldError("Enter your student ID to continue.");
      return;
    }
    if (selectedRole === "rider" && riderId.trim().length === 0) {
      setFieldError("Enter your rider ID to continue.");
      return;
    }
    if (
      selectedRole !== "student" &&
      staffCodeRequired &&
      staffCode.trim().length === 0
    ) {
      setStaffCodeError("Enter the staff access code to continue.");
      return;
    }

    setSubmitting(true);
    try {
      await signIn(selectedRole, {
        studentId: studentId.trim(),
        riderId: riderId.trim(),
        ...(staffCode.trim() ? { staffCode: staffCode.trim() } : {}),
      });
      navigate(homePathForRole(selectedRole), { replace: true });
    } catch (err) {
      setSubmitError(toFriendlyError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="cd-stack" style={{ maxWidth: "560px", margin: "0 auto" }}>
      <div className="cd-stack-sm">
        <h1>Sign in to Campus Drop</h1>
        <p className="cd-muted">
          Choose a demo role to explore coordinated campus hub pickup.
        </p>
      </div>

      {submitError ? (
        <Banner tone="danger" title="Sign in failed">
          {submitError}
        </Banner>
      ) : null}

      <form className="cd-stack" onSubmit={(e) => void handleSubmit(e)}>
        <div
          className="cd-stack-sm"
          role="group"
          aria-label="Choose your demo role"
        >
          {ROLE_OPTIONS.map((option) => {
            const active = selectedRole === option.role;
            return (
              <button
                key={option.role}
                type="button"
                aria-pressed={active}
                className={`cd-choice-card ${active ? "is-selected" : ""}`.trim()}
                onClick={() => {
                  setSelectedRole(option.role);
                  setFieldError(undefined);
                  setStaffCodeError(undefined);
                }}
              >
                <div className="cd-row-between">
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "10px",
                      fontWeight: 700,
                    }}
                  >
                    <Icon name={option.icon} size={18} />
                    <span>{option.title}</span>
                  </span>
                  {active ? <Icon name="checkCircle" size={18} /> : null}
                </div>
                <span className="cd-muted">{option.description}</span>
              </button>
            );
          })}
        </div>

        <Card className="cd-stack">
          {selectedRole === "student" ? (
            <Input
              label="Student ID"
              name="studentId"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              placeholder="e.g. stu-1"
              error={fieldError}
            />
          ) : selectedRole === "rider" ? (
            <Input
              label="Rider ID"
              name="riderId"
              value={riderId}
              onChange={(e) => setRiderId(e.target.value)}
              placeholder="e.g. rider-1"
              error={fieldError}
            />
          ) : (
            <p className="cd-muted">
              Hub desk access lets you ready incoming orders and verify pickup
              passes.
            </p>
          )}

          {selectedRole !== "student" && staffCodeRequired ? (
            <Input
              label="Staff access code"
              name="staffCode"
              type="password"
              value={staffCode}
              onChange={(e) => setStaffCode(e.target.value)}
              placeholder="Enter demo staff code"
              error={staffCodeError}
            />
          ) : null}

          <Button type="submit" loading={submitting} block>
            <span>Continue</span>
            <Icon name="chevronRight" size={16} />
          </Button>
        </Card>
      </form>
    </div>
  );
}
