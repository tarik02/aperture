"use client";

import * as React from "react";
import { Command as CommandPrimitive, defaultFilter } from "cmdk";
import { SearchIcon } from "lucide-react";

import { cn } from "../utils.ts";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog.tsx";

function Command({ className, ...props }: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "aperture:flex aperture:size-full aperture:flex-col aperture:overflow-hidden aperture:rounded-xl aperture:bg-popover aperture:text-popover-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** A list of commands over the page, found by what is typed at its top. */
function CommandDialog({
  title = "Command palette",
  description = "Search for a command to run",
  children,
  className,
  commandProps,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  children?: React.ReactNode;
  title?: string;
  description?: string;
  className?: string;
  commandProps?: React.ComponentProps<typeof Command>;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        showCloseButton={false}
        className={cn(
          "aperture:gap-0 aperture:overflow-hidden aperture:p-0 aperture:sm:top-[12svh] aperture:sm:max-w-xl aperture:sm:translate-y-0",
          className,
        )}
      >
        <DialogHeader className="aperture:sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Command
          className="aperture:**:data-[slot=command-input-wrapper]:h-12 aperture:[&_[cmdk-group-heading]]:px-2 aperture:[&_[cmdk-group-heading]]:font-medium aperture:[&_[cmdk-group-heading]]:text-muted-foreground aperture:[&_[cmdk-group]]:px-2 aperture:[&_[cmdk-item]]:px-2 aperture:[&_[cmdk-item]]:py-2.5"
          {...commandProps}
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div
      data-slot="command-input-wrapper"
      className="aperture:flex aperture:h-10 aperture:items-center aperture:gap-2 aperture:border-b aperture:px-3"
    >
      <SearchIcon className="aperture:size-4 aperture:shrink-0 aperture:opacity-50" />
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          "aperture:flex aperture:h-10 aperture:w-full aperture:rounded-md aperture:bg-transparent aperture:py-3 aperture:text-base aperture:outline-hidden aperture:placeholder:text-muted-foreground aperture:disabled:cursor-not-allowed aperture:disabled:opacity-50 aperture:sm:text-sm",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function CommandList({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "aperture:max-h-[min(24rem,60dvh)] aperture:scroll-py-1 aperture:overflow-x-hidden aperture:overflow-y-auto aperture:overscroll-contain",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({ ...props }: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className="aperture:py-6 aperture:text-center aperture:text-sm aperture:text-muted-foreground"
      {...props}
    />
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "aperture:overflow-hidden aperture:p-1 aperture:text-foreground aperture:[&_[cmdk-group-heading]]:px-2 aperture:[&_[cmdk-group-heading]]:py-1.5 aperture:[&_[cmdk-group-heading]]:text-xs aperture:[&_[cmdk-group-heading]]:font-medium aperture:[&_[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("aperture:-mx-1 aperture:h-px aperture:bg-border", className)}
      {...props}
    />
  );
}

function CommandItem({ className, ...props }: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "aperture:relative aperture:flex aperture:cursor-default aperture:items-center aperture:gap-2 aperture:rounded-md aperture:px-2 aperture:py-1.5 aperture:text-sm aperture:outline-hidden aperture:select-none aperture:data-[disabled=true]:pointer-events-none aperture:data-[disabled=true]:opacity-50 aperture:data-[selected=true]:bg-accent aperture:data-[selected=true]:text-accent-foreground aperture:[&_svg]:pointer-events-none aperture:[&_svg]:shrink-0 aperture:[&_svg:not([class*=size-])]:size-4 aperture:[&_svg:not([class*=text-])]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CommandShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "aperture:ml-auto aperture:text-xs aperture:tracking-widest aperture:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};

/** How well what is typed matches a command's name and its other words: none at 0. */
export const commandScore = (name: string, typed: string, keywords?: ReadonlyArray<string>) =>
  defaultFilter(name, typed, keywords === undefined ? undefined : [...keywords]);
