import { SkHead, SkTable } from "@/components/skeleton";

export default function Loading() {
  return (
    <>
      <SkHead sub />
      <SkTable rows={8} cols={5} title />
    </>
  );
}
