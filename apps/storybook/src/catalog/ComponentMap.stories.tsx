import type { Meta, StoryObj } from "@storybook/react-vite";
import { storyNameFromExport, toId } from "storybook/internal/csf";

/** Every other story file of the app, read for its meta and its stories' names. */
const STORY_FILES = import.meta.glob<Record<string, unknown>>(
  ["../**/*.stories.tsx", "!./ComponentMap.stories.tsx"],
  { eager: true },
);

/** One component of the map: where it sits in the sidebar, its states and its entry's story id. */
type Row = { title: string; group: string; name: string; states: string[]; entry: string };

/**
 * Returns a row per story file outside `Catalog/` that has an `AllStates` entry, sorted by title.
 * A component's states are the distinct `<State>` names of its `<State> · Desktop` stories; a
 * `Walk: …` story plays over a state and is not one.
 */
function rows(): Row[] {
  return Object.values(STORY_FILES)
    .flatMap((module) => {
      const meta = module.default as { id?: string; title?: string } | undefined;
      const title = meta?.title;
      if (!title || title.startsWith("Catalog/") || module.AllStates === undefined) return [];
      const states = Object.values(module).flatMap((story) => {
        const name = (story as { name?: unknown } | undefined)?.name;
        const match = typeof name === "string" ? /^(?!Walk: )(.+) · Desktop$/.exec(name) : null;
        return match ? [match[1]] : [];
      });
      const slash = title.indexOf("/");
      return [
        {
          title,
          group: title.slice(0, slash),
          name: title.slice(slash + 1),
          states: [...new Set(states)],
          entry: toId(meta.id ?? title, storyNameFromExport("AllStates")),
        },
      ];
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The table of every component outside `Catalog/`, each linking to its entry in the sidebar. */
function ComponentMapTable() {
  return (
    <table className="w-full border-collapse text-left text-sm">
      <caption className="pb-3 text-left text-xs text-muted-foreground">
        Every component of the Storybook, its group, its states and a link to its entry.
      </caption>
      <thead>
        <tr className="border-b border-border text-xs text-muted-foreground">
          <th scope="col" className="py-2 pr-4 font-medium">
            Group
          </th>
          <th scope="col" className="py-2 pr-4 font-medium">
            Component
          </th>
          <th scope="col" className="py-2 font-medium">
            States
          </th>
        </tr>
      </thead>
      <tbody>
        {rows().map((row) => (
          <tr key={row.title} className="border-b border-border align-top">
            <td className="py-2 pr-4 text-muted-foreground">{row.group}</td>
            <td className="py-2 pr-4">
              <a href={`./?path=/story/${row.entry}`} target="_top" className="underline">
                {row.name}
              </a>
            </td>
            <td className="py-2">{row.states.join(", ")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const meta: Meta = { title: "Catalog/Component map" };
export default meta;

export const ComponentMap: StoryObj = {
  name: "Component map",
  render: () => <ComponentMapTable />,
};
