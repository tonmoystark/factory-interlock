"use client";

import { useState } from "react";
import { PlusIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api-client";
import type { JunctionDTO } from "@/lib/frontend-types";

interface CreateJunctionDialogProps {
  onCreate: (input: { code: string; name: string }) => Promise<JunctionDTO>;
  disabled?: boolean;
}

export function CreateJunctionDialog({
  onCreate,
  disabled = false,
}: CreateJunctionDialogProps) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedCode = code.trim().toUpperCase().replace(/\s+/g, "_");
    const trimmedName = name.trim();

    if (normalizedCode.length < 2 || trimmedName.length < 2) {
      setFormError("Provide both a valid junction code (e.g. JUNCTION_B) and name.");
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const created = await onCreate({
        code: normalizedCode,
        name: trimmedName,
      });
      toast.add({
        title: `Created ${created.code}`,
        description: `${created.name} initialized in safe ALL_RED_IDLE / AUTOMATIC mode.`,
        type: "success",
      });
      setCode("");
      setName("");
      setOpen(false);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : "Failed to create junction";
      setFormError(msg);
      toast.add({
        title: "Junction creation failed",
        description: msg,
        type: "error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => {
          setFormError(null);
          setOpen(true);
        }}
      >
        <PlusIcon className="size-4" />
        New Junction
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Interlock Junction</DialogTitle>
            <DialogDescription>
              Dynamically provision a new corridor intersection initialized in
              safe <span className="font-mono font-medium">ALL_RED_IDLE</span>{" "}
              state.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="junction-code">Junction Code</Label>
              <Input
                id="junction-code"
                placeholder="JUNCTION_B"
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.toUpperCase().replace(/\s+/g, "_"))
                }
                disabled={submitting}
                className="font-mono"
                autoComplete="off"
                required
              />
              <p className="text-xs text-muted-foreground">
                Uppercase letters, numbers, underscores, or hyphens.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="junction-name">Display Name</Label>
              <Input
                id="junction-name"
                placeholder="Junction B - Loading Dock"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={submitting}
                autoComplete="off"
                required
              />
            </div>

            {formError && (
              <p className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {formError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOpen(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting && <Loader2Icon className="size-4 animate-spin" />}
                Create Junction
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
