"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useState } from "react";

export interface ProfileFormValues {
  city: string;
  state: string;
  workplace: string;
  jobTitle: string;
  bio: string;
  avatarUrl: string;
  xHandle: string;
  linkedinUrl: string;
  githubUrl: string;
  youtubeUrl: string;
  websiteUrl: string;
}

interface ProfileFormProps {
  initialProfile: ProfileFormValues;
}

const inputClass =
  "mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-[#0055FF] focus:outline-none focus:ring-1 focus:ring-[#0055FF]";
const labelClass = "block text-sm font-medium text-gray-700";

export function ProfileForm({ initialProfile }: ProfileFormProps) {
  const [values, setValues] = useState<ProfileFormValues>(initialProfile);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  function handleChange(
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) {
    const { name, value } = e.target;
    setValues((prev) => ({ ...prev, [name]: value }));
    setSaved(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    setIsSaving(true);
    try {
      const res = await fetch("/api/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || "Failed to save profile");
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save profile");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-gray-200 p-6">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-900">
        About you
      </h2>

      {error && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {error}
        </div>
      )}

      <div>
        <label htmlFor="avatarUrl" className={labelClass}>Profile photo URL</label>
        <input
          id="avatarUrl"
          name="avatarUrl"
          type="url"
          value={values.avatarUrl}
          onChange={handleChange}
          placeholder="https://example.com/your-photo.jpg"
          className={inputClass}
          disabled={isSaving}
        />
        <p className="mt-1 text-xs text-gray-500">
          Leave blank to use the photo from your OAuth provider.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="city" className={labelClass}>City</label>
          <input
            id="city"
            name="city"
            type="text"
            value={values.city}
            onChange={handleChange}
            placeholder="San Francisco"
            className={inputClass}
            disabled={isSaving}
          />
        </div>
        <div>
          <label htmlFor="state" className={labelClass}>State</label>
          <input
            id="state"
            name="state"
            type="text"
            value={values.state}
            onChange={handleChange}
            placeholder="CA"
            className={inputClass}
            disabled={isSaving}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="workplace" className={labelClass}>Workplace</label>
          <input
            id="workplace"
            name="workplace"
            type="text"
            value={values.workplace}
            onChange={handleChange}
            placeholder="Acme Inc."
            className={inputClass}
            disabled={isSaving}
          />
        </div>
        <div>
          <label htmlFor="jobTitle" className={labelClass}>Job title</label>
          <input
            id="jobTitle"
            name="jobTitle"
            type="text"
            value={values.jobTitle}
            onChange={handleChange}
            placeholder="Engineering Manager"
            className={inputClass}
            disabled={isSaving}
          />
        </div>
      </div>

      <div>
        <label htmlFor="bio" className={labelClass}>Bio</label>
        <textarea
          id="bio"
          name="bio"
          value={values.bio}
          onChange={handleChange}
          placeholder="A few sentences about you..."
          rows={4}
          maxLength={2000}
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div>
        <label htmlFor="xHandle" className={labelClass}>X (Twitter) handle</label>
        <input
          id="xHandle"
          name="xHandle"
          type="text"
          value={values.xHandle}
          onChange={handleChange}
          placeholder="yourhandle"
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div>
        <label htmlFor="linkedinUrl" className={labelClass}>LinkedIn URL</label>
        <input
          id="linkedinUrl"
          name="linkedinUrl"
          type="url"
          value={values.linkedinUrl}
          onChange={handleChange}
          placeholder="https://linkedin.com/in/yourname"
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div>
        <label htmlFor="githubUrl" className={labelClass}>GitHub URL</label>
        <input
          id="githubUrl"
          name="githubUrl"
          type="url"
          value={values.githubUrl}
          onChange={handleChange}
          placeholder="https://github.com/yourname"
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div>
        <label htmlFor="youtubeUrl" className={labelClass}>YouTube URL</label>
        <input
          id="youtubeUrl"
          name="youtubeUrl"
          type="url"
          value={values.youtubeUrl}
          onChange={handleChange}
          placeholder="https://youtube.com/@yourchannel"
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div>
        <label htmlFor="websiteUrl" className={labelClass}>Website URL</label>
        <input
          id="websiteUrl"
          name="websiteUrl"
          type="url"
          value={values.websiteUrl}
          onChange={handleChange}
          placeholder="https://yoursite.com"
          className={inputClass}
          disabled={isSaving}
        />
      </div>

      <div className="flex items-center gap-4 border-t border-gray-200 pt-4">
        <button
          type="submit"
          disabled={isSaving}
          className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC] disabled:opacity-50"
        >
          {isSaving ? "Saving..." : "Save profile"}
        </button>
        {saved && <span className="text-sm text-green-600">Saved</span>}
      </div>
    </form>
  );
}
