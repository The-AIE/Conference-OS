"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useState } from "react";
import { FieldHelp, fieldHelpDescribedById } from "@/components/field-help";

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
  /** Clerk display name — read-only, shown for context above the form fields. */
  accountName?: string | null;
  /** Clerk email — read-only. */
  accountEmail?: string | null;
}

const inputClass =
  "mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder-gray-400 focus:border-[#0055FF] focus:outline-none focus:ring-1 focus:ring-[#0055FF] disabled:bg-gray-50 disabled:text-gray-500";
const labelClass = "block text-sm font-medium text-gray-700";
const readonlyClass =
  "mt-1 w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700";

export function ProfileForm({
  initialProfile,
  accountName,
  accountEmail,
}: ProfileFormProps) {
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
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data?.error === "string" ? data.error : "Failed to save profile"
        );
      }
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save profile");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-6 rounded-xl border border-gray-200 bg-white p-6"
      noValidate
      aria-labelledby="profile-about-heading"
    >
      <div>
        <h2
          id="profile-about-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-900"
        >
          About you
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          These details are stored on your ConferenceOS profile and may appear
          on public speaker or attendee surfaces when you participate.
        </p>
      </div>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="min-h-[1.25rem]"
      >
        {error ? (
          <div className="rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
            {error}
          </div>
        ) : null}
        {saved && !error ? (
          <div className="rounded-md border border-green-200 bg-green-50 px-4 py-2 text-sm text-green-800">
            Profile saved.
          </div>
        ) : null}
      </div>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-gray-900">
          Sign-in identity
        </legend>
        <p className="text-xs text-gray-500">
          Managed by your account provider. Contact support if you need these
          changed.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="accountName" className={labelClass}>
              Name
            </label>
            <input
              id="accountName"
              type="text"
              value={accountName || "—"}
              readOnly
              disabled
              className={readonlyClass}
              aria-readonly="true"
            />
          </div>
          <div>
            <label htmlFor="accountEmail" className={labelClass}>
              Email
            </label>
            <input
              id="accountEmail"
              type="email"
              value={accountEmail || "—"}
              readOnly
              disabled
              className={readonlyClass}
              aria-readonly="true"
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-gray-900">
          Photo &amp; location
        </legend>

        <div>
          <label htmlFor="avatarUrl" className={`${labelClass} inline-flex items-center gap-1.5`}>
            Profile photo URL
            <FieldHelp fieldKey="profile.avatarUrl" label="Profile photo URL" />
          </label>
          <input
            id="avatarUrl"
            name="avatarUrl"
            type="url"
            value={values.avatarUrl}
            onChange={handleChange}
            placeholder="https://example.com/your-photo.jpg"
            className={inputClass}
            disabled={isSaving}
            autoComplete="photo"
            aria-describedby={fieldHelpDescribedById("profile.avatarUrl")}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="city" className={labelClass}>
              City
            </label>
            <input
              id="city"
              name="city"
              type="text"
              value={values.city}
              onChange={handleChange}
              placeholder="San Francisco"
              className={inputClass}
              disabled={isSaving}
              autoComplete="address-level2"
              maxLength={120}
            />
          </div>
          <div>
            <label htmlFor="state" className={labelClass}>
              State / region
            </label>
            <input
              id="state"
              name="state"
              type="text"
              value={values.state}
              onChange={handleChange}
              placeholder="CA"
              className={inputClass}
              disabled={isSaving}
              autoComplete="address-level1"
              maxLength={120}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-gray-900">Work</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="workplace" className={labelClass}>
              Workplace
            </label>
            <input
              id="workplace"
              name="workplace"
              type="text"
              value={values.workplace}
              onChange={handleChange}
              placeholder="Acme Inc."
              className={inputClass}
              disabled={isSaving}
              autoComplete="organization"
              maxLength={200}
            />
          </div>
          <div>
            <label htmlFor="jobTitle" className={labelClass}>
              Job title
            </label>
            <input
              id="jobTitle"
              name="jobTitle"
              type="text"
              value={values.jobTitle}
              onChange={handleChange}
              placeholder="Engineering Manager"
              className={inputClass}
              disabled={isSaving}
              autoComplete="organization-title"
              maxLength={200}
            />
          </div>
        </div>

        <div>
          <label htmlFor="bio" className={labelClass}>
            Bio
          </label>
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
            aria-describedby="bio-hint"
          />
          <p id="bio-hint" className="mt-1 text-xs text-gray-500">
            {values.bio.length}/2000 characters
          </p>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold text-gray-900">
          Social &amp; web
        </legend>

        <div>
          <label htmlFor="xHandle" className={labelClass}>
            X (Twitter) handle
          </label>
          <input
            id="xHandle"
            name="xHandle"
            type="text"
            value={values.xHandle}
            onChange={handleChange}
            placeholder="yourhandle"
            className={inputClass}
            disabled={isSaving}
            maxLength={50}
            autoComplete="username"
          />
        </div>

        <div>
          <label htmlFor="linkedinUrl" className={labelClass}>
            LinkedIn URL
          </label>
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
          <label htmlFor="githubUrl" className={labelClass}>
            GitHub URL
          </label>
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
          <label htmlFor="youtubeUrl" className={labelClass}>
            YouTube URL
          </label>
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
          <label htmlFor="websiteUrl" className={labelClass}>
            Website URL
          </label>
          <input
            id="websiteUrl"
            name="websiteUrl"
            type="url"
            value={values.websiteUrl}
            onChange={handleChange}
            placeholder="https://yoursite.com"
            className={inputClass}
            disabled={isSaving}
            autoComplete="url"
          />
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-4 border-t border-gray-200 pt-4">
        <button
          type="submit"
          disabled={isSaving}
          className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#0044CC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2 disabled:opacity-50"
        >
          {isSaving ? "Saving…" : "Save profile"}
        </button>
      </div>
    </form>
  );
}
