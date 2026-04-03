'use client';

export default function LoadingSpinner({ className = '' }: { className?: string }) {
  return (
    <div className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent h-5 w-5 ${className}`} role="status">
      <span className="sr-only">Loading...</span>
    </div>
  );
}
