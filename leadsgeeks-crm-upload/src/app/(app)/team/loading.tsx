import { SkHead, SkTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub button />
      <SkTable rows={10} cols={8} />
    </>
  );
}
