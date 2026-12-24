import { AccountHeadSkeleton, TabSkeleton } from "./skeletons";

export default function Loading() {
  return (
    <>
      <AccountHeadSkeleton />
      <TabSkeleton tab="overview" />
    </>
  );
}
