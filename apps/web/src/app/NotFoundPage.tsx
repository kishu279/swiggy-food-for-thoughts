import { Link } from "react-router";
import { Button } from "../components/Button.js";
import { EmptyState } from "../components/EmptyState.js";
import { useSession, homePathForRole } from "./session.js";

export function NotFoundPage() {
  const { session } = useSession();
  const target = session ? homePathForRole(session.role) : "/login";

  return (
    <div className="cd-stack">
      <h1 className="cd-sr-only">Page not found</h1>
      <EmptyState
        icon="alertTriangle"
        title="We could not find that page"
        description="The link may be out of date or belong to another section."
        action={
          <Link to={target}>
            <Button>Go back home</Button>
          </Link>
        }
      />
    </div>
  );
}
