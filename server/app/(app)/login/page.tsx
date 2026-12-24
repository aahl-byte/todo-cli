import { redirect } from "next/navigation";
import { LoginForm } from "@/components/LoginForm";
import { safeNext } from "@/lib/action-helpers";
import { gateHandle } from "@/lib/auth";
import { currentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Login({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  if (gateHandle() && (await currentUser())) redirect(safeNext(next ?? "/"));
  return (
    <main>
      <h1 className="brand" style={{ margin: "40px 0 16px" }}>todo</h1>
      {gateHandle()
        ? <p className="hint">Sign in through leaf-gate, at this server's front-door address.</p>
        : <LoginForm next={safeNext(next ?? "/")} />}
    </main>
  );
}
