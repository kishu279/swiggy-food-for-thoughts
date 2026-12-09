export function Skeleton({
  width = "100%",
  height = "20px",
}: {
  width?: string;
  height?: string;
}) {
  return (
    <div className="cd-skeleton" style={{ width, height }} aria-hidden="true" />
  );
}

export function CardSkeleton() {
  return (
    <div className="cd-card cd-stack-sm" aria-busy="true" aria-label="Loading">
      <Skeleton width="45%" height="22px" />
      <Skeleton width="75%" height="16px" />
      <Skeleton width="35%" height="16px" />
    </div>
  );
}
