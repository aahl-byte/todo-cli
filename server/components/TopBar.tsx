import Link from "next/link";
import { logoutAction } from "@/app/actions";
import { gateHandle } from "@/lib/auth";
import type { Project } from "@/lib/views";
import { jiraReadOnly } from "@/lib/jira/config";
import { Live } from "./Live";
import { Nav } from "./Nav";
import { Toaster } from "./Toaster";
import { Tooltips } from "./ui";

export function TopBar({ handle, project, all }: { handle: string; project?: Project; all: Project[] }) {
  return (
    <header className="topbar">
      <Link href="/" className="brand">todo</Link>
      {all.length > 1 ? (
        <details className="switcher">
          <summary className="label">{project ? project.name || project.key : "projects"}<span className="caret">▾</span></summary>
          <div className="menu">
            {all.map((p) => <Link key={p.key} href={`/p/${p.key}`}>{p.name || p.key}</Link>)}
            <Link href="/displays" className="menu-extra">wall display</Link>
          </div>
        </details>
      ) : project && <span className="label proj">{project.name || project.key}</span>}
      {project && <Nav projectKey={project.key} deployStep={project.deploy_step} />}
      <span className="spacer" />
      {jiraReadOnly() && <span className="tag" data-tip="Jira is mirrored here; nothing is written back">Jira read-only</span>}
      {project && <Link href={`/p/${project.key}/new`} className="add"><span className="pl" aria-hidden="true">+</span>request</Link>}
      <Live project={project?.key} cursor={project?.seq} reviewSeq={project?.review_seq} />
      <details className="switcher user">
        <summary className="label">{handle}<span className="caret">▾</span></summary>
        <div className="menu"><Link href="/displays">wall display</Link><Link href="/devices">command lines</Link>{!gateHandle() && <form action={logoutAction}><button className="add">sign out</button></form>}</div>
      </details>
      <Toaster />
      <Tooltips />
    </header>
  );
}
