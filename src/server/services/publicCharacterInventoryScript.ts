/**
 * Browsing controls for the Equipment section of the public sheet: search,
 * equipped and type filters, grouping, sorting and folding. It only hides and
 * reorders what the page already holds; it saves and fetches nothing.
 *
 * Each item is one `<tbody>` in containment order, so a row's container is the
 * nearest earlier row one level up. Rows are hidden with `data-hidden`, which the
 * stylesheet honours only on screen while the script runs, so paper and a saved
 * copy get every item. Rows move only when the order changes, which keeps the
 * focused control and the reader's place.
 */
export const inventoryScript = `
(() => {
  const root = document.getElementById('equipment');
  const tools = root && root.querySelector('.inv-tools');
  if (!tools) return;
  const search = tools.querySelector('input[type="search"]');
  const equippedOnly = tools.querySelector('input[name="equipped"]');
  const type = tools.querySelector('select');
  const group = tools.querySelector('input[name="group"]');
  const clear = tools.querySelector('[data-clear]');
  const foldAll = tools.querySelectorAll('[data-fold-all]');
  const status = tools.querySelector('output');
  const none = root.querySelector('.inv-none');
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const typeRanks = new Map(Array.from(type.options, (option, rank) => [option.value, rank]));
  // Fragment targets are numbered in reading order; a copy saved while sorted keeps them.
  const position = body => Number(body.id.slice(body.id.lastIndexOf('-') + 1));

  const tables = Array.from(root.querySelectorAll('table.inv'), table => {
    for (const old of table.querySelectorAll('tbody.type-head')) old.remove();
    const open = [];
    const bodies = Array.from(table.querySelectorAll('tbody.item')).sort(
      (a, b) => position(a) - position(b));
    const rows = bodies.map((body, index) => {
      const depth = Number(body.dataset.depth);
      const parent = depth ? open[depth - 1] : null;
      const name = body.querySelector('.item-name').textContent;
      const row = {
        body, index, parent, name,
        search: name.toLocaleLowerCase(),
        types: body.dataset.types.split('|'),
        equipped: body.hasAttribute('data-equipped'),
        fold: body.querySelector('.fold'),
        closed: false,
        children: [],
      };
      if (parent) parent.children.push(row);
      open[depth] = row;
      return row;
    });
    return { table, rows, sort: { key: 'name', down: false }, closed: false,
      toggle: table.querySelector('.fold-group'), order: '', sections: new Map(),
      closedTypes: new Set() };
  });

  function hide(element, hidden) {
    element.toggleAttribute('data-hidden', hidden);
  }

  function comparator({ key, down }) {
    return (a, b) => {
      const first = key === 'name'
        ? collator.compare(a.name, b.name)
        : Number(a.body.dataset[key]) - Number(b.body.dataset[key]);
      return (down ? -first : first) || collator.compare(a.name, b.name) || a.index - b.index;
    };
  }

  /** Containment order, with each container's contents sorted among themselves. */
  function nested(rows, compare) {
    const pending = rows.filter(row => !row.parent).sort(compare).reverse();
    const ordered = [];
    while (pending.length) {
      const row = pending.pop();
      ordered.push(row);
      pending.push(...[...row.children].sort(compare).reverse());
    }
    return ordered;
  }

  function heading(label, rows) {
    const body = document.createElement('tbody');
    body.className = 'type-head';
    const cell = body.insertRow().appendChild(document.createElement('th'));
    cell.colSpan = 4;
    cell.scope = 'rowgroup';
    const button = cell.appendChild(document.createElement('button'));
    button.type = 'button';
    button.className = 'fold-type';
    button.dataset.type = label;
    button.appendChild(document.createElement('span')).className = 'chevron';
    const count = rows.filter(row => row.types[0] === label).length;
    button.append(label + ' · ' + count + (count === 1 ? ' item' : ' items'));
    return { body, button };
  }

  /** Moves rows only when sorting or grouping changes their order. */
  function arrange(entry, grouped) {
    const { table, rows, sort } = entry;
    const wanted = grouped + ' ' + sort.key + ' ' + sort.down;
    if (entry.order === wanted) return;
    entry.order = wanted;
    for (const { body } of entry.sections.values()) body.remove();
    entry.sections.clear();
    const compare = comparator(sort);
    const ordered = grouped
      ? [...rows].sort((a, b) => typeRanks.get(a.types[0]) - typeRanks.get(b.types[0]) || compare(a, b))
      : nested(rows, compare);
    for (const row of ordered) {
      const label = row.types[0];
      if (grouped && !entry.sections.has(label)) {
        const section = heading(label, rows);
        entry.sections.set(label, section);
        table.append(section.body);
      }
      table.append(row.body);
    }
  }

  function foldedAway(row) {
    for (let parent = row.parent; parent; parent = parent.parent) if (parent.closed) return true;
    return false;
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const filtering = query !== '' || equippedOnly.checked || type.value !== '';
    const grouped = group.checked;
    let matched = 0;
    let total = 0;
    for (const entry of tables) {
      const { table, rows, sort, toggle } = entry;
      const matches = new Set();
      const kept = new Set();
      for (const row of rows) {
        if (!row.search.includes(query)) continue;
        if (equippedOnly.checked && !row.equipped) continue;
        if (type.value && !row.types.includes(type.value)) continue;
        matches.add(row);
        // A match keeps the containers that say where it is.
        for (let at = row; at && !kept.has(at); at = at.parent) kept.add(at);
      }
      matched += matches.size;
      total += rows.length;

      arrange(entry, grouped);
      const listed = new Set();
      for (const row of rows) {
        const label = row.types[0];
        const found = (grouped ? matches : kept).has(row);
        if (found) listed.add(label);
        const shown = filtering
          ? found
          : !entry.closed && (grouped ? !entry.closedTypes.has(label) : !foldedAway(row));
        hide(row.body, !shown);
        row.body.classList.toggle('flat', grouped);
        if (row.fold) {
          row.fold.disabled = filtering || grouped;
          row.fold.setAttribute('aria-expanded', String(filtering || !row.closed));
        }
      }
      for (const [label, { body, button }] of entry.sections) {
        hide(body, filtering ? !listed.has(label) : entry.closed);
        button.disabled = filtering;
        button.setAttribute('aria-expanded', String(filtering || !entry.closedTypes.has(label)));
      }
      hide(table, filtering && matches.size === 0);
      if (toggle) {
        toggle.disabled = filtering;
        toggle.setAttribute('aria-expanded', String(filtering || !entry.closed));
      }
      for (const button of table.querySelectorAll('[data-sort]')) {
        button.disabled = false;
        const cell = button.parentElement;
        if (button.dataset.sort === sort.key)
          cell.setAttribute('aria-sort', sort.down ? 'descending' : 'ascending');
        else cell.removeAttribute('aria-sort');
      }
    }
    for (const button of foldAll) button.disabled = filtering || grouped;
    status.textContent = filtering ? matched + ' of ' + total + ' items match' : '';
    clear.hidden = !filtering;
    if (none) none.toggleAttribute('data-shown', filtering && matched === 0);
  }

  function clearFilters() {
    search.value = '';
    equippedOnly.checked = false;
    type.value = '';
  }

  /** A link to an item opens whatever hides it, then goes to its row. */
  function reveal() {
    const target = document.getElementById(location.hash.slice(1));
    const entry = target && tables.find(({ rows }) => rows.some(row => row.body === target));
    if (!entry) return;
    const row = entry.rows.find(candidate => candidate.body === target);
    if (target.hasAttribute('data-hidden')) clearFilters();
    entry.closed = false;
    entry.closedTypes.delete(row.types[0]);
    for (let parent = row.parent; parent; parent = parent.parent) parent.closed = false;
    render();
    const cell = target.querySelector('th');
    cell.tabIndex = -1;
    cell.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }

  tools.addEventListener('input', render);
  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const entry = tables.find(({ table }) => table.contains(button));
    if (button.dataset.sort) {
      const { sort } = entry;
      sort.down = sort.key === button.dataset.sort && !sort.down;
      sort.key = button.dataset.sort;
    } else if (button.matches('.fold-group')) {
      entry.closed = !entry.closed;
    } else if (button.matches('.fold-type')) {
      const { closedTypes } = entry;
      if (!closedTypes.delete(button.dataset.type)) closedTypes.add(button.dataset.type);
    } else if (button.matches('.fold')) {
      const row = entry.rows.find(candidate => candidate.fold === button);
      row.closed = !row.closed;
    } else if (button.dataset.foldAll) {
      for (const { rows } of tables)
        for (const row of rows) row.closed = button.dataset.foldAll === 'closed' && !!row.fold;
    } else if (button.matches('[data-clear]')) {
      clearFilters();
      search.focus();
    } else return;
    render();
  });
  addEventListener('hashchange', reveal);
  // Browsers may restore typed values on Back, so render from the controls.
  render();
  reveal();
})();
`;
