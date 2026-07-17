export interface GitHubPushParams {
  repoOwner: string;
  repoName: string;
  token: string;
  filePath: string;
  content: string;
  message: string;
}

interface GitHubFileResponse {
  sha?: string;
}

export async function pushToGitHub({
  repoOwner,
  repoName,
  token,
  filePath,
  content,
  message,
}: GitHubPushParams): Promise<{ sha: string; url: string }> {
  const apiUrl = `https://api.github.com/repos/${repoOwner}/${repoName}/contents/${filePath}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github.v3+json",
    "Content-Type": "application/json",
  };

  // Check if the file already exists to get its SHA (required for updates)
  let existingSha: string | undefined;
  try {
    const existingRes = await fetch(apiUrl, { headers });
    if (existingRes.ok) {
      const existing: GitHubFileResponse = await existingRes.json();
      existingSha = existing.sha;
    }
  } catch {
    // File doesn't exist yet, that's fine
  }

  // Create or update the file
  const body: Record<string, string> = {
    message,
    content: Buffer.from(content, "utf-8").toString("base64"),
  };
  if (existingSha) {
    body.sha = existingSha;
  }

  const res = await fetch(apiUrl, {
    method: "PUT",
    headers,
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`GitHub API error (${res.status}): ${errorBody}`);
  }

  const result = await res.json();
  return {
    sha: result.content?.sha || result.commit?.sha || "unknown",
    url: result.content?.html_url || `https://github.com/${repoOwner}/${repoName}/blob/main/${filePath}`,
  };
}
