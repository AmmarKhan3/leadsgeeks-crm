import { Sk, SkCard, SkStats, SkTable } from "@/components/skeleton";

/** Breadcrumb, account header card and the tab row, in their real sizes. */
export function AccountHeadSkeleton() {
  return (
    <>
      <div className="row small"><Sk w={90} h={12} /><Sk w={8} h={12} /><Sk w={140} h={12} /></div>
      <div className="card acct-head" aria-busy="true" aria-label="Loading">
        <div className="id">
          <div className="row"><Sk w={280} h={30} /><Sk w={70} h={22} round /></div>
          <div className="meta" style={{ marginTop: 10 }}><Sk w={120} h={12} /><Sk w={140} h={12} /><Sk w={130} h={12} /></div>
          <div className="quick" style={{ marginTop: 14, display: "flex", gap: 8 }}><Sk w={100} h={30} /><Sk w={190} h={30} /></div>
        </div>
        <div className="owners">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="owner stack" style={{ gap: 6 }}><Sk w={70} h={10} /><Sk w={110} h={24} round /></div>
          ))}
        </div>
      </div>
      <div className="tabs">
        {[70, 140, 80, 60, 150, 100].map((w, i) => <span key={i} style={{ padding: "12px 14px" }}><Sk w={w} h={14} /></span>)}
      </div>
    </>
  );
}

/** The body of one tab while it loads. */
export function TabSkeleton({ tab }: { tab: string }) {
  if (tab === "checklist") return <SkTable rows={10} cols={4} title />;
  if (tab === "reports") return <SkTable rows={4} cols={5} title />;
  if (tab === "billing")
    return (
      <>
        <SkStats n={4} />
        <div className="grid c21"><SkTable rows={4} cols={5} title /><SkCard lines={5} /></div>
      </>
    );
  if (tab === "notes" || tab === "timeline" || tab === "followups") return <SkCard lines={8} h={360} />;
  return (
    <div className="grid c2">
      <div className="stack"><SkCard lines={6} /><SkCard lines={4} /></div>
      <div className="stack"><SkCard lines={3} /><SkCard lines={2} /><SkCard lines={5} /></div>
    </div>
  );
}
