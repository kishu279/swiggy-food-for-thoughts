import { Link } from "react-router";
import { Button } from "../../components/Button.js";
import { Card } from "../../components/Card.js";
import { useSession } from "../../app/session.js";

export function LoginStubPage() {
  const { signIn } = useSession();
  return (
    <Card className="cd-stack">
      <h1>Sign in to Campus Drop</h1>
      <Button onClick={() => void signIn("student", { studentId: "stu-1" })}>
        Continue as student
      </Button>
    </Card>
  );
}

export function StudentHomeStubPage() {
  return (
    <Card className="cd-stack">
      <h1>Student Home</h1>
      <Link to="/student/new">Order for pickup</Link>
    </Card>
  );
}

export function StudentNewOrderStubPage() {
  return (
    <Card className="cd-stack">
      <h1>New Pickup Order</h1>
    </Card>
  );
}

export function StudentOrdersStubPage() {
  return (
    <Card className="cd-stack">
      <h1>My Orders</h1>
    </Card>
  );
}

export function StudentTrackingStubPage() {
  return (
    <Card className="cd-stack">
      <h1>Track Order</h1>
    </Card>
  );
}
