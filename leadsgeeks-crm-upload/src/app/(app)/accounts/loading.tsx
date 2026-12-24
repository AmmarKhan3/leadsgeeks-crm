import { Sk, SkHead, SkTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub button />
      <div className="card">
        <div className="card-h filterbar">
          <Sk w={320} h={36} round />
          <div className="row" style={{ gap: 6 }}>{[70, 72, 80, 110].map((w, i) => <Sk key={i} w={w} h={30} round />)}</div>
        </div>
        <SkTable rows={12} cols={8} bare />
      </div>
    </>
  );
}
