import { SkCard, SkHead } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub />
      <div className="stack" style={{ gap: 16 }}><SkCard lines={6} /><SkCard lines={5} /><SkCard lines={4} /></div>
    </>
  );
}
