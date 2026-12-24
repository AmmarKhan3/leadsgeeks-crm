import { Sk, SkHead } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub button />
      <div className="card card-b stack" style={{ maxWidth: 760, gap: 18 }}>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="row" style={{ gap: 12, flexWrap: "nowrap" }}>
            <Sk w={30} h={30} round />
            <div className="stack" style={{ gap: 6, flex: 1 }}><Sk w={`${80 - ((i * 13) % 30)}%`} h={13} /><Sk w={110} h={10} /></div>
          </div>
        ))}
      </div>
    </>
  );
}
