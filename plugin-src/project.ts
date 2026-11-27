// The project: listing, import, bins, items, open and save.

commands.get_project = async (a) => {
  const p = await activeProject();
  const active = await p.getActiveSequence().catch(() => null);
  const sequences = await Promise.all(
    (await p.getSequences()).map(async (s) => {
      const o: Record<string, unknown> = { id: s.guid.toString(), name: s.name };
      try {
        o.item_id = (await s.getProjectItem()).getId();
      } catch {
        // a sequence without a project item (being created)
      }
      if (active && active.guid.toString() === o.id) o.active = true;
      return o;
    }),
  );
  const o: Record<string, unknown> = { name: p.name, path: p.path, premiere: uxp.host.version, sequences };
  const ins = await p.getInsertionBin().catch(() => null);
  if (ins && ins.getId() !== ppro.ProjectItem.cast(await p.getRootItem()).getId()) o.insertion_bin = { id: ins.getId(), name: ins.name };
  if (a.media_path !== undefined) {
    // findItemsMatchingMediaPath only ever checks the item it is called on (seen live, 26.5): walk the bins instead.
    const want = lower(a.media_path);
    const matches: Record<string, unknown>[] = [];
    const walk = async (f: FolderItem): Promise<void> => {
      for (const it of await f.getItems()) {
        const k = await kindOf(it);
        if (k === "bin") await walk(ppro.FolderItem.cast(it));
        else if (k === "clip" && lower(await ppro.ClipProjectItem.cast(it).getMediaFilePath().catch(() => "")).includes(want)) matches.push(await itemInfo(it, k));
      }
    };
    await walk(await p.getRootItem());
    o.matches = matches;
    return o;
  }
  if (a.depth > 0) {
    const budget = { left: a.max_items ?? 200, skipped: 0 };
    o.items = await listItems(await findBin(p, a.bin_id), 1, a.depth, budget);
    if (budget.skipped) o.items_not_shown = budget.skipped;
  }
  return o;
};

commands.import_media = async (a) => {
  const p = await activeProject();
  const bin = await findBin(p, a.bin_id);
  const before = new Set((await bin.getItems()).map((i) => i.getId()));
  // Premiere rejects an explicit undefined (seen live): the root bin is passed as itself.
  const ok = await p.importFiles(a.paths, true, ppro.ProjectItem.cast(bin), !!a.image_sequence);
  const added = (await bin.getItems()).filter((i) => !before.has(i.getId()));
  if (!added.length) {
    fail("PR_ERROR", `Premiere imported nothing${ok ? "" : " (it reported a failure)"}.`, "Check the files exist and are a format Premiere reads; an item already in the bin is not imported twice.");
  }
  const items = await Promise.all(added.map(async (i) => itemInfo(i, await kindOf(i))));
  return added.length < a.paths.length ? { items, note: `${a.paths.length - added.length} file(s) were not imported (unreadable, or a duplicate).` } : { items };
};

commands.create_bin = async (a) => {
  const p = await activeProject();
  const parent = await findBin(p, a.parent_id);
  const before = new Set((await parent.getItems()).map((i) => i.getId()));
  await commit(p, a.query ? "create search bin" : "create bin", () => [a.query ? parent.createSmartBinAction(a.name, a.query) : parent.createBinAction(a.name, true)]);
  const bin = (await parent.getItems()).find((i) => !before.has(i.getId()));
  if (!bin) fail("PR_ERROR", "Premiere did not create the bin.");
  return itemInfo(bin, "bin");
};

/** The sequence whose project item has this id. */
async function sequenceOfItem(p: Project, id: string): Promise<Sequence> {
  for (const s of await p.getSequences()) {
    if ((await s.getProjectItem()).getId() === id) return s;
  }
  return fail("NOT_FOUND", `No sequence belongs to item ${id}.`);
}

commands.edit_item = async (a) => {
  const p = await activeProject();
  const f = await findItem(p, a.item_id);
  if (a.delete) {
    if (a.name !== undefined || a.move_to !== undefined || a.label !== undefined) fail("BAD_ARGS", "delete can't be combined with other changes.");
    if (f.kind === "sequence") {
      if (!(await p.deleteSequence(await sequenceOfItem(p, a.item_id)))) fail("PR_ERROR", `Premiere did not delete sequence ${f.item.name}.`);
    } else {
      await commit(p, "delete item", () => [f.parent.createRemoveItemAction(f.item)]);
    }
    return { deleted: { id: a.item_id, name: f.item.name, kind: f.kind } };
  }
  let target: FolderItem | null = null;
  if (a.move_to !== undefined) {
    if (a.move_to === a.item_id) fail("BAD_ARGS", "An item can't be moved into itself.");
    target = await findBin(p, a.move_to);
  }
  await commit(p, "edit item", () => {
    const actions: Action[] = [];
    if (a.name !== undefined) actions.push(f.item.createSetNameAction(a.name));
    if (a.label !== undefined) actions.push(f.item.createSetColorLabelAction(constant("ProjectItemColorLabel", a.label)));
    if (target) actions.push(f.parent.createMoveItemAction(f.item, target));
    return actions;
  });
  const now = await findItem(p, a.item_id);
  const o = await itemInfo(now.item, now.kind);
  if (target) o.bin = target.name;
  return o;
};

commands.open_project = async (a) => {
  // Dialogs wait for a person; by default they are turned off so the call can't hang on one.
  const o = new ppro.OpenProjectOptions();
  const dialogs = !!a.dialogs;
  o.setShowConvertProjectDialog(dialogs);
  o.setShowLocateFileDialog(dialogs);
  o.setShowWarningDialog(dialogs);
  o.setAddToMRUList(a.add_to_recent !== false);
  const p = await ppro.Project.open(a.path, o);
  if (!p) fail("PR_ERROR", `Premiere could not open ${a.path}.`, "Check it is a Premiere project (.prproj) this version can read.");
  return { name: p.name, path: p.path };
};

commands.save_project = async (a) => {
  const p = await activeProject();
  const ok = a.path ? await p.saveAs(a.path) : await p.save();
  if (!ok) fail("PR_ERROR", "Premiere did not save the project.", "Check the folder is writable and no dialog is open.");
  return { saved: p.path };
};
