'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { AlertTriangle } from 'lucide-react';
import { Dialog } from 'radix-ui';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  onConfirm: () => void;
  onCancel: () => void;
  isDangerous?: boolean;
}

export default function ConfirmDialog({
  open,
  title,
  description,
  onConfirm,
  onCancel,
  isDangerous = true,
}: ConfirmDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => !nextOpen && onCancel()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-gray-700 bg-gray-800 shadow-2xl focus:outline-none">
          <div className="space-y-4 p-6">
          <div className="flex items-start gap-3">
            {isDangerous && (
              <div className="flex-shrink-0">
                <AlertTriangle aria-hidden="true" className="h-6 w-6 text-red-500" />
              </div>
            )}
            <div className="flex-1">
              <Dialog.Title className="text-lg font-semibold text-white">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-sm text-gray-400">
                {description}
              </Dialog.Description>
            </div>
          </div>

          <div className="flex gap-3 justify-end pt-4 border-t border-gray-700">
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg bg-gray-700 px-4 py-2 font-medium text-white transition hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              onClick={onConfirm}
              className={`rounded-lg px-4 py-2 font-medium text-white transition focus-visible:outline-none focus-visible:ring-2 ${
                isDangerous
                  ? 'bg-red-600 hover:bg-red-700 focus-visible:ring-red-300'
                  : 'bg-blue-600 hover:bg-blue-700 focus-visible:ring-blue-300'
              }`}
            >
              {isDangerous ? 'Delete' : 'Confirm'}
            </button>
          </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
