import { Sk, SkCard, SkHead, SkStats, SkTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead eyebrow button />
      <SkStats n={5} />
      <div className="grid c21">
        <SkCard lines={6} h={300} />
        <SkCard lines={4} h={300} />
      </div>
      <div className="card">
        <div className="card-h"><Sk w={140} h={16} /><div className="spacer" /><Sk w={110} h={30} /></div>
        <SkTable rows={8} cols={7} bare />
      </div>
    </>
  );
}
