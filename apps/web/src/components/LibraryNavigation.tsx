import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Command } from "../commands/registry.js";
import { projectSearchKey, statusCount, ui, uiFill } from "../ui-locale.js";
import { CommandPalette } from "./CommandPalette.js";
import { DeskIcon } from "./DeskTools.js";
import "./library-navigation.css";

interface NavigationProps {
  section: string;
  onSection: (id: string) => void;
  counts: Record<string, number>;
  collections: readonly string[];
  onCollection: (
    name: string,
    action: "create" | "rename" | "remove" | "drop",
    data?: string,
  ) => void;
  savedViews: readonly string[];
  onView: (name: string) => void;
  onManageViews: () => void;
  onStorage: () => void;
  collapsed: boolean;
  onCollapse: () => void;
  drawer: boolean;
  onCloseDrawer: () => void;
}

type IconName = React.ComponentProps<typeof DeskIcon>["icon"];

function IconButton({
  icon,
  label,
  onClick,
}: {
  icon: IconName;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="lib-nav-icon"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <DeskIcon icon={icon} />
    </button>
  );
}

const PROJECT_TYPE = "application/x-accapo-project";

export function LibraryNavigation(props: NavigationProps) {
  const { drawer, onCloseDrawer, collapsed, onCollection } = props;
  const [editing, setEditing] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!drawer) return;
    const narrow = window.matchMedia("(max-width: 899px)");
    const resize = () => {
      if (!narrow.matches) onCloseDrawer();
    };
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, [drawer, onCloseDrawer]);

  if (collapsed && !drawer) return null;
  const visit = (run: () => void) => {
    if (drawer) onCloseDrawer();
    run();
  };
  function item(id: string, label: string, icon: IconName) {
    const count = props.counts[id];
    // Other items are named by their content, which includes the count.
    const collection =
      icon === "folder"
        ? ui("Collection: {name}").replace("{name}", () => label) +
          (count === undefined ? "" : `, ${statusCount(count, "project")}`)
        : undefined;
    return (
      <button
        type="button"
        className="lib-nav-link"
        aria-current={props.section === id ? "page" : undefined}
        aria-label={collection}
        title={collection && label}
        onClick={() => visit(() => props.onSection(id))}
      >
        <DeskIcon icon={icon} />
        <bdi>{label}</bdi>
        {count !== undefined && (
          <span className="lib-nav-count">{count}</span>
        )}
      </button>
    );
  }
  const navigation = (
    <nav className="lib-nav" aria-label={ui("Project navigation")}>
      <div className="lib-nav-heading">
        <span>{ui("Library")}</span>
        {drawer ? (
          <IconButton
            icon="close"
            label={ui("Close navigation")}
            onClick={onCloseDrawer}
          />
        ) : (
          <IconButton
            icon="collapse"
            label={ui("Collapse navigation")}
            onClick={props.onCollapse}
          />
        )}
      </div>
      {item("all", ui("All projects"), "gallery")}
      {item("pinned", ui("Pinned"), "pin")}
      {item("recent", ui("Recent"), "recent")}
      {props.counts.shared !== undefined &&
        item("shared", ui("Shared with me"), "shared")}
      <div className="lib-nav-heading">
        <span>{ui("Collections")}</span>
        <IconButton
          icon="plus"
          label={ui("New collection")}
          onClick={() => setEditing("")}
        />
      </div>
      {props.collections.length === 0 && (
        <button
          type="button"
          className="lib-nav-link lib-nav-empty"
          onClick={() => setEditing("")}
        >
          {ui("Create a collection")}
        </button>
      )}
      {props.collections.map((name) => (
        <div
          className="lib-nav-folder"
          key={name}
          data-drop={dropTarget === name || undefined}
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(PROJECT_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setDropTarget(name);
          }}
          onDragLeave={(event) => {
            if (
              !(
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              )
            )
              setDropTarget(null);
          }}
          onDrop={(event) => {
            setDropTarget(null);
            const ids = event.dataTransfer.getData(PROJECT_TYPE);
            if (!ids) return;
            event.preventDefault();
            onCollection(name, "drop", ids);
          }}
        >
          {item("collection:" + name, name, "folder")}
          <IconButton
            icon="more"
            label={uiFill("Manage collection: {name}", { name })}
            onClick={() => setEditing(name)}
          />
        </div>
      ))}
      <div className="lib-nav-heading">
        <span>{ui("Saved views")}</span>
        <IconButton
          icon="manage"
          label={ui("Manage saved views")}
          onClick={() => visit(props.onManageViews)}
        />
      </div>
      {props.savedViews.length === 0 && (
        <button
          type="button"
          className="lib-nav-link lib-nav-empty"
          onClick={() => visit(props.onManageViews)}
        >
          {ui("Save current view")}
        </button>
      )}
      {props.savedViews.map((name) => (
        <button
          key={name}
          type="button"
          className="lib-nav-link"
          title={name}
          onClick={() => visit(() => props.onView(name))}
        >
          <DeskIcon icon="view" />
          <bdi>{name}</bdi>
        </button>
      ))}
      <div className="lib-nav-utility">
        {item("trash", ui("Trash"), "trash")}
        <button
          type="button"
          className="lib-nav-link"
          onClick={() => visit(props.onStorage)}
        >
          <DeskIcon icon="storage" />
          {ui("Storage & recovery")}
        </button>
      </div>
    </nav>
  );

  return (
    <>
      {drawer ? (
        <NavigationDialog
          label={ui("Project navigation")}
          className="lib-nav-drawer"
          close={onCloseDrawer}
        >
          {navigation}
        </NavigationDialog>
      ) : (
        navigation
      )}
      {editing !== null && (
        <CollectionEditor
          name={editing}
          collections={props.collections}
          onCollection={onCollection}
          close={() => setEditing(null)}
        />
      )}
    </>
  );
}

function NavigationDialog({
  className,
  label,
  close,
  children,
}: {
  className: string;
  label: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      {children}
    </dialog>
  );
}

export function collectionNameError(
  value: string,
  original: string,
  collections: readonly string[],
) {
  const name = value.trim();
  if (!name) return "Enter a collection name.";
  if (name.length > 60) return "Use at most 60 characters.";
  if (
    collections.some(
      (item) =>
        item !== original && projectSearchKey(item) === projectSearchKey(name),
    )
  )
    return "A collection with this name already exists.";
  return null;
}

function CollectionEditor({
  name,
  collections,
  onCollection,
  close,
}: Pick<NavigationProps, "collections" | "onCollection"> & {
  name: string;
  close: () => void;
}) {
  const [value, setValue] = useState(name);
  const [confirm, setConfirm] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirm) cancel.current?.focus();
  }, [confirm]);
  const label = ui(
    confirm
      ? "Remove collection"
      : name
        ? "Manage collection"
        : "New collection",
  );
  const [beforeName, afterName] = ui(
    "Remove {name} from Collections? All its projects will stay in your library.",
  ).split("{name}");
  const error = collectionNameError(value, name, collections);
  return (
    <NavigationDialog className="lib-collection" label={label} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (confirm) onCollection(name, "remove");
          else if (error || value.trim() === name) return;
          else if (name) onCollection(name, "rename", value.trim());
          else onCollection(value.trim(), "create");
          close();
        }}
      >
        <h2>{label}</h2>
        {confirm ? (
          <p>
            {beforeName}
            <bdi>{name}</bdi>
            {afterName}
          </p>
        ) : (
          <>
            <label htmlFor="collection-name">{ui("Collection name")}</label>
            <input
              id="collection-name"
              maxLength={60}
              value={value}
              autoComplete="off"
              aria-invalid={Boolean(value && error)}
              aria-describedby={
                value && error ? "collection-name-error" : undefined
              }
              onChange={(event) => setValue(event.target.value)}
            />
            {value && error && (
              <small id="collection-name-error">{ui(error)}</small>
            )}
          </>
        )}
        <div className="lib-collection-actions">
          {name && !confirm && (
            <button
              className="lib-collection-remove"
              type="button"
              onClick={() => setConfirm(true)}
            >
              {ui("Remove collection")}
            </button>
          )}
          <button ref={cancel} type="button" onClick={close}>
            {ui("Cancel")}
          </button>
          <button
            className={
              confirm ? "lib-collection-delete" : "lib-collection-save"
            }
            type="submit"
            disabled={!confirm && (!!error || value.trim() === name)}
          >
            {ui(
              confirm
                ? "Confirm removal"
                : name
                  ? "Rename collection"
                  : "Create collection",
            )}
          </button>
        </div>
      </form>
    </NavigationDialog>
  );
}

interface PaletteProps {
  commands: readonly { label: string; run: () => void; shortcut?: string }[];
  projects: readonly { id: string; name: string; run: () => void }[];
  onClose: () => void;
}

export function libraryCommands({
  commands,
  projects,
}: Omit<PaletteProps, "onClose">): Command[] {
  return [
    ...commands.map(({ label, run, shortcut }, index) => ({
      id: "library-action:" + index,
      title: label,
      group: ui("Actions"),
      run,
      ...(shortcut ? { shortcut } : {}),
    })),
    ...projects.map(({ id, name, run }) => ({
      id: "open-project:" + id,
      title: name,
      group: ui("Projects"),
      keywords: [ui("Open") + " " + name],
      run,
    })),
  ];
}

export function LibraryPalette({ onClose, ...props }: PaletteProps) {
  return (
    <CommandPalette
      open
      commands={libraryCommands(props)}
      onClose={onClose}
      inputLabel={ui("Search projects or commands")}
      placeholder={ui("Search projects or commands…")}
    />
  );
}
