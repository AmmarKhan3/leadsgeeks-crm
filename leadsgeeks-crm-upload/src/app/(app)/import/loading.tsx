import { Sk, SkHead } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub />
      <div className="card" style={{ maxWidth: 820 }}>
        <div className="card-b stack" style={{ gap: 14 }}>
          <div className="row" style={{ justifyContent: "space-between" }}><Sk w="60%" h={12} /><Sk w={170} h={36} /></div>
          <Sk h={120} />
          <Sk w="70%" h={12} /><Sk w="55%" h={12} /><Sk w="65%" h={12} />
        </div>
      </div>
    </>
  );
}
