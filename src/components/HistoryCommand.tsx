import type { ProjectEntry } from "@/hooks/useProjects";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";

export interface HistoryCommandProps {
  /** Palette open state — App owns it (⌘K and the History button set it). */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The project list to search, from `useProjects()`. */
  projects: ProjectEntry[];
  /** Fired when a project is picked (click or keyboard selection). */
  onPick: (project: ProjectEntry) => void;
}

/**
 * HistoryCommand — the project palette: a `Command` inside a `Dialog`.
 *
 * Presentation only: App owns the open state and the resume flow; this
 * component renders the project list (cmdk filters on the input) and reports
 * the pick. Each item keys on the slug but MATCHES on slug and title — cmdk
 * filters on `value` alone, so a slug-only value made a project findable by
 * its slug and invisible by the words a user actually remembers. The status,
 * when the brain recorded one, rides along on the right.
 */
export default function HistoryCommand({
  open,
  onOpenChange,
  projects,
  onPick,
}: HistoryCommandProps) {
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="History"
      description="Pick a research project to resume."
    >
      <Command>
        <CommandInput placeholder="Search projects…" />
        <CommandList>
          <CommandEmpty>No projects found.</CommandEmpty>
          <CommandGroup heading="Projects">
            {projects.map((project) => (
              <CommandItem
                key={project.slug}
                value={`${project.slug} ${project.title}`}
                onSelect={() => onPick(project)}
              >
                <span className="truncate">{project.title}</span>
                {project.status !== undefined ? (
                  <CommandShortcut>{project.status}</CommandShortcut>
                ) : null}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
