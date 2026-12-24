import { SkCard, SkHead } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead />
      <div className="grid c2">
        <div className="stack"><SkCard lines={5} /><SkCard lines={6} /></div>
        <div className="stack"><SkCard lines={4} /><SkCard lines={4} /></div>
      </div>
    </>
  );
}
