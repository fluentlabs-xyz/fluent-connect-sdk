import { slugify } from "../lib/slug";
import { FluentLogin } from "./FluentLogin";

const TRAILS = ["Ridge Loop", "Lakeside Path"];

export default function Home() {
  return (
    <main>
      <h1>Trail Notes</h1>
      <FluentLogin />
      <ul>
        {TRAILS.map((trail) => (
          <li key={slugify(trail)}>{trail}</li>
        ))}
      </ul>
    </main>
  );
}
