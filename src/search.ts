import { spawn } from "child_process";
import type { Session, SearchResult } from "./types";
import { extractAllUserMessages } from "./sessions";

export async function semanticSearch(
  query: string,
  options: { days?: number; topK?: number } = {}
): Promise<SearchResult[]> {
  const { days = 1, topK = 20 } = options;

  // Check if semtools search is available
  const hasSearch = await checkSearchAvailable();
  if (!hasSearch) {
    throw new Error(
      "semtools not installed. Run: npm i -g @llamaindex/semtools"
    );
  }

  // Extract all user messages with session context
  const messages = await extractAllUserMessages({ days });

  if (messages.length === 0) {
    return [];
  }

  // Create input for search tool
  const searchInput = messages
    .map((m, i) => `[${i}] ${m.content.replace(/\n/g, " ")}`)
    .join("\n");

  // Run semantic search
  const searchOutput = await runSearch(searchInput, query, topK);

  // Parse results
  const results: SearchResult[] = [];
  const lines = searchOutput.split("\n");

  for (const line of lines) {
    // Match lines like: <stdin>:123::124 (0.456)
    const match = line.match(/<stdin>:(\d+)::\d+ \(([0-9.]+)\)/);
    if (match) {
      const index = parseInt(match[1], 10);
      const score = parseFloat(match[2]);

      if (messages[index]) {
        results.push({
          session: messages[index].session,
          matchedContent: messages[index].content.slice(0, 200),
          score,
          query,
        });
      }
    }
  }

  // Deduplicate by session ID
  const seen = new Set<string>();
  return results.filter((r) => {
    if (seen.has(r.session.id)) return false;
    seen.add(r.session.id);
    return true;
  });
}

async function checkSearchAvailable(): Promise<boolean> {
  try {
    const proc = Bun.spawn(["which", "search"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    await proc.exited;
    return proc.exitCode === 0;
  } catch {
    return false;
  }
}

async function runSearch(
  input: string,
  query: string,
  topK: number
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("search", [query, "--top-k", String(topK), "--n-lines", "0"], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(new Error(stderr || `Search failed with code ${code}`));
      }
    });

    proc.stdin.write(input);
    proc.stdin.end();
  });
}
