"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import { pushBackupToGitHub, updateGithubSettings } from "@/app/(admin)/admin/actions";
import { Download, GitBranch, Settings } from "lucide-react";

type Event = {
  id: string;
  name: string;
  slug: string;
  githubRepo: string | null;
  githubToken: string | null;
};

type BackupLog = {
  id: string;
  eventId: string | null;
  details: string | null;
  createdAt: Date;
  event: { name: string; slug: string } | null;
};

export function BackupsClient({
  events,
  backupLogs,
}: {
  events: Event[];
  backupLogs: BackupLog[];
}) {
  const [isPending, startTransition] = useTransition();
  const [selectedEventId, setSelectedEventId] = useState(events[0]?.id || "");
  const [showConfig, setShowConfig] = useState(false);
  const [githubRepo, setGithubRepo] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const router = useRouter();

  const selectedEvent = events.find((e) => e.id === selectedEventId);

  async function handleExport() {
    if (!selectedEventId) {
      toast.error("Please select an event");
      return;
    }

    try {
      const res = await fetch("/api/admin/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: selectedEventId }),
      });

      if (!res.ok) throw new Error("Export failed");

      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `backup-${selectedEvent?.slug || "event"}-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Configuration exported successfully");
    } catch {
      toast.error("Failed to export configuration");
    }
  }

  async function handlePushToGitHub() {
    if (!selectedEventId) {
      toast.error("Please select an event");
      return;
    }

    startTransition(async () => {
      try {
        const result = await pushBackupToGitHub(selectedEventId);
        if (result.success) {
          toast.success(`Pushed to GitHub (SHA: ${result.sha?.slice(0, 7)})`);
          router.refresh();
        } else {
          toast.error(result.error || "Failed to push to GitHub");
        }
      } catch {
        toast.error("Failed to push backup to GitHub");
      }
    });
  }

  async function handleSaveConfig() {
    if (!selectedEventId) return;

    startTransition(async () => {
      try {
        await updateGithubSettings(selectedEventId, {
          githubRepo: githubRepo || undefined,
          githubToken: githubToken || undefined,
        });
        toast.success("GitHub configuration saved");
        setShowConfig(false);
        router.refresh();
      } catch {
        toast.error("Failed to save configuration");
      }
    });
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Export & Backup</CardTitle>
          <CardDescription>
            Export event configurations as JSON or push directly to a GitHub repository
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Select Event</Label>
            <Select value={selectedEventId} onValueChange={setSelectedEventId}>
              <SelectTrigger>
                <SelectValue placeholder="Select an event" />
              </SelectTrigger>
              <SelectContent>
                {events.map((event) => (
                  <SelectItem key={event.id} value={event.id}>
                    {event.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedEvent && (
            <div className="rounded-lg border p-3 bg-muted/30 text-sm">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">GitHub Repo:</span>
                {selectedEvent.githubRepo ? (
                  <Badge variant="secondary">{selectedEvent.githubRepo}</Badge>
                ) : (
                  <span className="text-muted-foreground italic">Not configured</span>
                )}
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <Button variant="outline" onClick={handleExport} disabled={!selectedEventId}>
              <Download className="size-4 mr-2" />
              Export Configuration
            </Button>
            <Button
              onClick={handlePushToGitHub}
              disabled={isPending || !selectedEventId || !selectedEvent?.githubRepo}
            >
              <GitBranch className="size-4 mr-2" />
              {isPending ? "Pushing..." : "Push to GitHub"}
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setShowConfig(!showConfig);
                if (selectedEvent) {
                  setGithubRepo(selectedEvent.githubRepo || "");
                  setGithubToken("");
                }
              }}
            >
              <Settings className="size-4 mr-2" />
              Configure
            </Button>
          </div>
        </CardContent>
      </Card>

      {showConfig && (
        <Card>
          <CardHeader>
            <CardTitle>GitHub Configuration</CardTitle>
            <CardDescription>
              Set the GitHub repository and access token for {selectedEvent?.name}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="githubRepo">Repository (owner/name)</Label>
              <Input
                id="githubRepo"
                value={githubRepo}
                onChange={(e) => setGithubRepo(e.target.value)}
                placeholder="mrhinkle/conference-os-backups"
              />
              <p className="text-xs text-muted-foreground">
                Format: owner/repo-name. The repo must already exist.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="githubToken">Personal Access Token</Label>
              <Input
                id="githubToken"
                type="password"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="ghp_..."
              />
              <p className="text-xs text-muted-foreground">
                Token needs &quot;repo&quot; scope. Leave blank to keep existing token or use GITHUB_PAT env variable.
              </p>
            </div>
            <div className="flex gap-2">
              <Button onClick={handleSaveConfig} disabled={isPending}>
                {isPending ? "Saving..." : "Save Configuration"}
              </Button>
              <Button variant="outline" onClick={() => setShowConfig(false)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Backup History</CardTitle>
          <CardDescription>Recent backups pushed to GitHub</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Event</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>SHA</TableHead>
                <TableHead>Link</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {backupLogs.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground py-6">
                    No backups yet
                  </TableCell>
                </TableRow>
              )}
              {backupLogs.map((log) => {
                let details: { sha?: string; url?: string; filePath?: string } = {};
                try {
                  details = JSON.parse(log.details || "{}");
                } catch { /* ignore */ }

                return (
                  <TableRow key={log.id}>
                    <TableCell className="font-medium">
                      {log.event?.name || "Unknown"}
                    </TableCell>
                    <TableCell>
                      {new Date(log.createdAt).toLocaleString()}
                    </TableCell>
                    <TableCell>
                      <code className="text-xs">
                        {details.sha?.slice(0, 7) || "-"}
                      </code>
                    </TableCell>
                    <TableCell>
                      {details.url ? (
                        <a
                          href={details.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-primary hover:underline"
                        >
                          View on GitHub
                        </a>
                      ) : (
                        "-"
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
