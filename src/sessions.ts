import { glob } from "glob";
import { readFile, stat } from "fs/promises";
import { basename, dirname } from "path";
import { homedir } from "os";
import type { Session, JsonlEntry, SessionMessage } from "./types";

const PROJECTS_DIR = `${homedir()}/.claude/projects`;

export async function getSessions(options: {
  limit?: number;
  days?: number;
  project?: string;
} = {}): Promise<Session[]> {
  const { limit = 50, days, project } = options;

  const pattern = project
    ? `${PROJECTS_DIR}/*${project}*/*.jsonl`
    : `${PROJECTS_DIR}/**/*.jsonl`;

  const files = await glob(pattern, {
    ignore: ["**/agent-*.jsonl"],
  });

  const sessions: Session[] = [];

  for (const filePath of files) {
    try {
      const stats = await stat(filePath);
      const modifiedAt = stats.mtime;

      // Filter by days if specified
      if (days) {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - days);
        if (modifiedAt < cutoff) continue;
      }

      const content = await readFile(filePath, "utf-8");
      const lines = content.trim().split("\n");

      let firstMessage = "";
      let messageCount = 0;
      let sessionId = basename(filePath, ".jsonl");

      for (const line of lines) {
        try {
          const entry: JsonlEntry = JSON.parse(line);

          if (entry.sessionId) {
            sessionId = entry.sessionId;
          }

          if (entry.type === "user" && entry.message?.content) {
            messageCount++;
            if (!firstMessage) {
              const content = entry.message.content;
              if (typeof content === "string") {
                firstMessage = content.slice(0, 120);
              } else if (Array.isArray(content)) {
                const text = content.find(
                  (c) => c.type === "text" || typeof c === "string"
                );
                if (text) {
                  firstMessage = (
                    typeof text === "string" ? text : text.text || ""
                  ).slice(0, 120);
                }
              }
            }
          }
        } catch {
          // Skip malformed lines
        }
      }

      if (!firstMessage) continue;

      const projectDir = basename(dirname(filePath));
      // Convert encoded path back to real filesystem path
      // e.g., "-Users-johnlindquist-dev-myproject" -> "/Users/johnlindquist/dev/myproject"
      // Note: "--" in the encoded path represents "." (e.g., "--config" -> "/.config")
      const originalDir = projectDir
        .replace(/--/g, "/.")  // Handle dot directories first (--config -> /.config)
        .replace(/-/g, "/")     // Then replace remaining dashes with slashes
        .replace(/^\//, "");    // Remove leading slash, we'll add it back
      const normalizedDir = "/" + originalDir;
      const projectPath = projectDir
        .replace(/-/g, "/")
        .replace(/^\/Users\/[^/]+\//, "~/");

      sessions.push({
        id: sessionId,
        project: projectPath.split("/").pop() || projectDir,
        projectPath,
        originalDir: normalizedDir,
        filePath,
        firstMessage,
        messageCount,
        modifiedAt,
      });
    } catch {
      // Skip inaccessible files
    }
  }

  // Sort by modification time, newest first
  sessions.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());

  return sessions.slice(0, limit);
}

export async function getSessionMessages(
  session: Session
): Promise<SessionMessage[]> {
  const content = await readFile(session.filePath, "utf-8");
  const lines = content.trim().split("\n");
  const messages: SessionMessage[] = [];

  for (const line of lines) {
    try {
      const entry: JsonlEntry = JSON.parse(line);

      if (
        (entry.type === "user" || entry.type === "assistant") &&
        entry.message?.content
      ) {
        const content = entry.message.content;
        let text = "";

        if (typeof content === "string") {
          text = content;
        } else if (Array.isArray(content)) {
          const textContent = content.find(
            (c) => c.type === "text" || typeof c === "string"
          );
          if (textContent) {
            text = typeof textContent === "string" ? textContent : textContent.text || "";
          }
        }

        if (text) {
          messages.push({
            type: entry.type as "user" | "assistant",
            content: text,
            timestamp: entry.timestamp,
          });
        }
      }
    } catch {
      // Skip malformed lines
    }
  }

  return messages;
}

export async function extractAllUserMessages(options: {
  days?: number;
} = {}): Promise<Array<{ session: Session; content: string }>> {
  const sessions = await getSessions({ limit: 1000, days: options.days });
  const results: Array<{ session: Session; content: string }> = [];

  for (const session of sessions) {
    const messages = await getSessionMessages(session);
    for (const msg of messages) {
      if (msg.type === "user") {
        results.push({ session, content: msg.content });
      }
    }
  }

  return results;
}
