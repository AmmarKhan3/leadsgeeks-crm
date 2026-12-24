// Browser harness for the double-submit guards: a notes composer using the real SubmitButton, and the real
// two-step setup form. Server actions are stubbed (tests/guards/stub.tsx). Bundled by esbuild; never part of the app.
import { createRoot } from "react-dom/client";
import { SubmitButton } from "@/components/submit-button";
import { SetupStep } from "@/app/mfa/forms";
import { addNote } from "@/app/(app)/accounts/[id]/actions";

const view = new URLSearchParams(location.search).get("view");
const root = createRoot(document.getElementById("root")!);
if (view === "setup") {
  root.render(<SetupStep name="Pat" email="pat@x.test" role="cs" next="/dashboard" alreadyOn={false} enrollment={{ factorId: "f-1", qr: "data:,", secret: "ABCDEFGHIJKLMNOP" }} />);
} else {
  root.render(
    <form action={addNote.bind(null, "acc-1")}>
      <textarea id="body" name="body" required />
      <input type="date" id="due" name="due_on" />
      <SubmitButton className="btn" pendingLabel="Posting…">Post</SubmitButton>
    </form>,
  );
}
