import { test, expect, type Locator, type Page } from "@playwright/test";

async function signIn(page: Page, email: string) {
  await page.goto("http://127.0.0.1:5174");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill("demo-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
}

const LABELS: Record<string, string> = { editor: "Editor", commenter: "Commenter", viewer: "Viewer", python: "Python", javascript: "JavaScript" };

/** Opens one of the app's Select menus and picks an option (they are not native <select>s). */
async function pick(trigger: Locator, value: string) {
  await trigger.click();
  await trigger.page().getByRole("listbox").getByRole("option", { name: LABELS[value] ?? value, exact: true }).click();
}

test("local API: persistence, previews, registered sharing, role changes and revocation", async ({
  page,
  browser,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await signIn(page, "demo@example.com");
  await expect(
    page.getByText("Local demo: edits are saved", { exact: false }),
  ).toBeVisible();
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("person3-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  const editor = page.locator(".cm-content");
  await expect(editor).toBeVisible();
  await expect(page.locator(".conn-connected")).toBeVisible();
  const documentUrl = page.url();

  // Saving is done by the collaboration server; the browser only reflects the status it reports.
  await editor.fill('print("persistent")');
  await expect(page.locator(".save-saved")).toBeVisible();
  await page.reload();
  await expect(page.locator(".cm-content")).toHaveText('print("persistent")');

  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByLabel("Version label")
    .fill("Snapshot one");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Save version", exact: true })
    .click();
  await page
    .getByRole("list", { name: "Saved versions" })
    .getByRole("button", { name: /^Snapshot one/ })
    .click();
  await expect(page.locator("pre.preview")).toHaveText('print("persistent")');
  await page
    .getByRole("button", { name: "Back to current", exact: true })
    .click();
  await page.getByRole("button", { name: /Run$/, exact: false }).click();
  await expect(
    page.getByText("[Local fixture] No code was executed.", { exact: false }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share document" });
  await share
    .getByLabel("Email to share with")
    .fill("not-registered@example.com");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share.getByRole("alert")).toHaveText(
    "No registered user has this email address.",
  );
  await share.getByLabel("Email to share with").fill("grace@example.com");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share.getByLabel("Role for Grace")).toHaveText("Editor");

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  try {
    await signIn(guest, "grace@example.com");
    await guest.getByRole("link").filter({ hasText: "person3-e2e.py" }).click();
    await expect(guest.locator(".cm-content")).toHaveText(
      'print("persistent")',
    );
    await expect(guest.getByRole("button", { name: /Run$/ })).toBeEnabled();

    const changeRole = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && r.url().endsWith("/collaborators"),
    );
    await pick(share.getByLabel("Role for Grace"), "viewer");
    expect((await changeRole).status()).toBe(200);
    await guest.reload();
    await expect(
      guest.getByText("You have view-only access.", { exact: false }),
    ).toBeVisible();
    await expect(guest.getByRole("button", { name: /Run$/ })).toBeDisabled();
    const oldText = await guest.locator(".cm-content").innerText();
    await guest.locator(".cm-content").click();
    await guest.keyboard.type("unauthorized edit");
    await expect(guest.locator(".cm-content")).toHaveText(oldText);

    await share
      .getByRole("button", { name: "Remove Grace", exact: true })
      .click();
    await expect(share.getByLabel("Role for Grace")).toHaveCount(0);
    await guest.goto(documentUrl);
    await guest.reload();
    await expect(guest.getByRole("alert")).toHaveText("This document doesn't exist or you don't have access.");
    await guest.getByRole("link", { name: "Back to documents" }).click();
    await expect(
      guest.getByRole("link").filter({ hasText: "person3-e2e.py" }),
    ).toHaveCount(0);
  } finally {
    await guestContext.close();
  }
  await share.getByRole("button", { name: "Done", exact: true }).click();
  await page.goto("http://127.0.0.1:5174");
  await page
    .getByRole("button", { name: "Delete person3-e2e.py", exact: true })
    .click();
  const confirmDelete = page.getByRole("dialog", { name: "Delete document" });
  await confirmDelete
    .getByLabel("Type the document name to confirm")
    .fill("person3-e2e.py");
  await confirmDelete
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(
    page.getByRole("link").filter({ hasText: "person3-e2e.py" }),
  ).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("live collaboration: an edit appears in another browser without reloading", async ({
  page,
  browser,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await signIn(page, "demo@example.com");
  await page.getByRole("link").filter({ hasText: "hello.py" }).click();
  await expect(page.locator(".conn-connected")).toBeVisible();

  const guestContext = await browser.newContext();
  const guest = await guestContext.newPage();
  try {
    await signIn(guest, "grace@example.com");
    await guest.getByRole("link").filter({ hasText: "hello.py" }).click();
    await expect(guest.locator(".conn-connected")).toBeVisible();

    await page.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type('\nprint("live from demo")');
    await expect(guest.locator(".cm-content")).toContainText(
      'print("live from demo")',
    );
    await expect(page.locator(".save-saved")).toBeVisible();

    await guest.locator(".cm-content").click();
    await guest.keyboard.press("ControlOrMeta+End");
    await guest.keyboard.type('\nprint("live from grace")');
    await expect(page.locator(".cm-content")).toContainText(
      'print("live from grace")',
    );
  } finally {
    await guestContext.close();
  }
  expect(pageErrors).toEqual([]);
});

test("each account gets its own presence color for avatar and cursor", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await signIn(other, "grace@example.com");
    await other.getByText("hello.py", { exact: true }).click();
    await other.locator(".cm-line").first().click();
    await other.keyboard.press("End");

    const avatars = page
      .getByLabel("People in this document")
      .locator("> span");
    await expect(avatars).toHaveCount(2);
    const colors = await avatars.evaluateAll((els) =>
      els.map((e) => getComputedStyle(e).backgroundColor),
    );
    expect(new Set(colors).size).toBe(2);
    const caret = page.locator(".cm-ySelectionCaret").first();
    await expect(caret).toBeVisible();
    const graceColor = await page
      .getByLabel("People in this document")
      .getByTitle("Grace")
      .evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(
      await caret.evaluate(
        (e) =>
          getComputedStyle(e).borderLeftColor ||
          getComputedStyle(e).backgroundColor,
      ),
    ).toBe(graceColor);
    // You come first, slightly larger, with your role just to the left; the title keeps only the language.
    const group = page.getByLabel("People in this document");
    const me = group.locator("> span").first();
    await expect(me).toHaveAttribute("title", "Demo User (you)");
    const [meBox, otherBox] = [
      (await me.boundingBox())!,
      (await group.locator("> span").nth(1).boundingBox())!,
    ];
    expect(meBox.width).toBeGreaterThan(otherBox.width);
    const role = page.getByLabel("Your role");
    await expect(role).toHaveText("owner");
    const roleBox = (await role.boundingBox())!;
    expect(roleBox.x + roleBox.width).toBeLessThanOrEqual(meBox.x);
    expect(meBox.x - (roleBox.x + roleBox.width)).toBeLessThan(16);
    const banner = page.getByRole("banner");
    await expect(banner.getByText("owner", { exact: true })).toHaveCount(1);
    const titleBox = (await banner
      .getByText("hello.py", { exact: true })
      .boundingBox())!;
    const langBox = (await banner
      .getByText("Python", { exact: true })
      .boundingBox())!;
    expect(langBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
    expect(langBox.x).toBeLessThan(titleBox.x + titleBox.width + 24);
    // Language is a yellow-tinted bubble; the save status is plain text, not a bubble.
    const warnBg = await page.evaluate(() => {
      const d = document.createElement("div");
      d.className = "bg-warn-bg";
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(banner.getByText("Python", { exact: true })).toHaveCSS(
      "background-color",
      warnBg,
    );
    await expect(page.locator(".save-saved")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)",
    );
    // Title, language, connection and save status share one text baseline.
    // A zero-size probe placed right after the first text, inside an inline wrapper, sits on that text's baseline.
    const baseline = (loc: ReturnType<typeof page.locator>) =>
      loc.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode() as Text;
        const wrap = document.createElement("span");
        const probe = document.createElement("span");
        probe.style.cssText =
          "display:inline-block;width:0;height:0;vertical-align:baseline";
        text.replaceWith(wrap);
        wrap.append(text, probe);
        const y = probe.getBoundingClientRect().top;
        wrap.replaceWith(text);
        return Math.round(y);
      });
    const titleLine = await baseline(
      banner.getByText("hello.py", { exact: true }),
    );
    for (const loc of [
      banner.getByText("Python", { exact: true }),
      page.locator(".conn-connected"),
      page.locator(".save-saved"),
    ]) {
      expect(Math.abs((await baseline(loc)) - titleLine)).toBeLessThanOrEqual(
        1,
      );
    }
    // Grace's own account pill avatar uses the same color as her presence avatar.
    const pillAvatar = other
      .getByRole("button", { name: "Grace, account menu" })
      .locator("span > span")
      .first();
    expect(
      await pillAvatar.evaluate((e) => getComputedStyle(e).backgroundColor),
    ).toBe(graceColor);
  } finally {
    await otherContext.close();
  }
});

test("a document can be created as JavaScript: default name, highlighting, badge and .js downloads", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Language")).toHaveText("Python");
  await expect(dialog.getByLabel("Title")).toHaveAttribute(
    "placeholder",
    "untitled.py",
  );
  await pick(dialog.getByLabel("Language"), "javascript");
  await expect(dialog.getByLabel("Title")).toHaveAttribute(
    "placeholder",
    "untitled.js",
  );
  await dialog.getByRole("button", { name: "Create", exact: true }).click();

  await expect(
    page.getByRole("banner").getByText("untitled.js", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("banner").getByText("JavaScript", { exact: true }),
  ).toBeVisible();
  const editor = page.locator(".cm-content");
  await editor.fill("const total = 1;\nconsole.log(total);");
  // JavaScript highlighting: `const` is a keyword (Python would leave it plain).
  const keyword = editor.getByText("const", { exact: true });
  const kwColor = await page.evaluate(() =>
    getComputedStyle(document.documentElement)
      .getPropertyValue("--syn-kw")
      .trim(),
  );
  const rgb = await page.evaluate((hex) => {
    const d = document.createElement("div");
    d.style.color = hex;
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  }, kwColor);
  await expect(keyword).toHaveCSS("color", rgb);
  await expect(page.locator(".save-saved")).toBeVisible();

  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await page
    .getByRole("list", { name: "Saved versions" })
    .getByRole("button", { name: "Download Current", exact: true })
    .click();
  const download = page.waitForEvent("download");
  await page
    .getByRole("dialog", { name: "Download file" })
    .getByRole("button", { name: "Download", exact: true })
    .click();
  expect((await download).suggestedFilename()).toBe("untitled.js");

  await page.getByRole("link", { name: "Back to documents" }).click();
  const card = page.getByRole("link").filter({ hasText: "untitled.js" });
  await expect(card).toContainText("JavaScript");
  await page
    .getByRole("button", { name: "Delete untitled.js", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Type the document name to confirm")
    .fill("untitled.js");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(card).toHaveCount(0);
});

test("one avatar per account, even with the document open in several tabs", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  const secondTab = await page.context().newPage();
  await secondTab.goto(page.url());
  await expect(secondTab.locator(".cm-content")).toBeVisible();
  const graceContext = await browser.newContext();
  try {
    const grace = await graceContext.newPage();
    await signIn(grace, "grace@example.com");
    for (let i = 0; i < 2; i++) {
      const tab = i === 0 ? grace : await graceContext.newPage();
      if (i) await tab.goto(page.url());
      else await tab.getByText("hello.py", { exact: true }).click();
      await expect(tab.locator(".cm-content")).toBeVisible();
    }
    for (const view of [page, secondTab]) {
      const avatars = view
        .getByLabel("People in this document")
        .locator("> span");
      await expect(avatars).toHaveCount(2);
      await expect(avatars.first()).toHaveAttribute("title", "Demo User (you)");
      await expect(avatars.nth(1)).toHaveAttribute("title", "Grace");
    }
  } finally {
    await graceContext.close();
    await secondTab.close();
  }
});

test("role changes and removal reach an open session at once, without a refresh", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("roles-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.locator(".cm-content").fill("x = 1");
  await expect(page.locator(".save-saved")).toBeVisible();
  const url = page.url();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share document" });
  await share.getByLabel("Email to share with").fill("grace@example.com");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await expect(share.getByLabel("Role for Grace")).toHaveText("Editor");

  const graceContext = await browser.newContext();
  try {
    const grace = await graceContext.newPage();
    await signIn(grace, "grace@example.com");
    await grace.goto(url);
    const role = grace.getByLabel("Your role");
    await expect(role).toHaveText("editor");
    await grace.locator(".cm-line").first().click();
    await grace.keyboard.press("End");
    await grace.keyboard.type(" # grace");
    await expect(page.locator(".cm-content")).toContainText("x = 1 # grace");

    await pick(share.getByLabel("Role for Grace"), "viewer");
    await expect(grace.getByRole("status")).toContainText(
      "Your access changed to viewer",
    );
    await expect(role).toHaveText("viewer");
    const before = await grace.locator(".cm-content").innerText();
    await grace.locator(".cm-line").first().click();
    await grace.keyboard.type("blocked");
    await expect(grace.locator(".cm-content")).not.toContainText("blocked");
    expect(await grace.locator(".cm-content").innerText()).toBe(before);

    await pick(share.getByLabel("Role for Grace"), "editor");
    await expect(grace.getByRole("status")).toContainText(
      "Your access changed to editor",
    );
    await expect(role).toHaveText("editor");
    await grace.locator(".cm-line").first().click();
    await grace.keyboard.press("End");
    await grace.keyboard.type("!");
    await expect(page.locator(".cm-content")).toContainText("x = 1 # grace!");

    await share
      .getByRole("button", { name: "Remove Grace", exact: true })
      .click();
    await expect(grace.getByRole("alert")).toHaveText(
      "Your access to this document was removed.",
    );
  } finally {
    await graceContext.close();
  }
  await share.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("link", { name: "Back to documents" }).click();
  await page
    .getByRole("button", { name: "Delete roles-e2e.py", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Type the document name to confirm")
    .fill("roles-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
});

test("document cards: name and trash icon, then plain-text language and role, last editor, numeric date", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("cards-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await page.locator(".cm-content").fill("x = 1");
  await expect(page.locator(".save-saved")).toBeVisible();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share document" });
  await share.getByLabel("Email to share with").fill("grace@example.com");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await share.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("link", { name: "Back to documents" }).click();

  const card = page.getByRole("link").filter({ hasText: "cards-e2e.py" });
  const lines = card.locator("[data-card-line]");
  await expect(lines).toHaveText([
    "cards-e2e.py",
    "Python",
    "owner",
    "Last edited by Demo User",
    /^\d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2}\s?[AP]M$/, // numeric month/day/year
  ]);
  // Language and role are colored text only: no background, no border.
  const warnText = await page.evaluate(() => {
    const d = document.createElement("div");
    d.className = "text-warn";
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  });
  for (const label of ["Python", "owner"]) {
    await expect(card.getByText(label, { exact: true })).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(card.getByText(label, { exact: true })).toHaveCSS("border-top-width", "0px");
  }
  await expect(card.getByText("Python", { exact: true })).toHaveCSS("color", warnText);
  // Name on the left and the trash icon at the right of the same row; language and role below.
  await expect(card.locator("hr")).toHaveCount(0);
  const trash = page.getByRole("button", { name: "Delete cards-e2e.py", exact: true });
  await expect(trash).toBeVisible();
  const [cardBox, nameBox, trashBox, langBox] = [
    (await card.boundingBox())!,
    (await card.getByText("cards-e2e.py", { exact: true }).boundingBox())!,
    (await trash.boundingBox())!,
    (await card.getByText("Python", { exact: true }).boundingBox())!,
  ];
  expect(trashBox.x).toBeGreaterThan(nameBox.x + nameBox.width);
  expect(Math.abs(trashBox.y + trashBox.height / 2 - (nameBox.y + nameBox.height / 2))).toBeLessThan(4);
  expect(cardBox.x + cardBox.width - (trashBox.x + trashBox.width)).toBeLessThan(24);
  expect(langBox.y).toBeGreaterThan(nameBox.y + nameBox.height - 1);
  const ownerRowHeight = (await card.locator("[data-card-row]").boundingBox())!.height;
  // The role's text starts where the name's text starts.
  const textLeft = (loc: ReturnType<typeof page.locator>) =>
    loc.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(
        document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!,
      );
      return range.getBoundingClientRect().left;
    });
  expect(
    Math.abs(
      (await textLeft(card.getByText("owner", { exact: true }))) -
        (await textLeft(card.getByText("cards-e2e.py", { exact: true }))),
    ),
  ).toBeLessThanOrEqual(1);

  const graceContext = await browser.newContext();
  try {
    const grace = await graceContext.newPage();
    await signIn(grace, "grace@example.com");
    const graceCard = grace
      .getByRole("link")
      .filter({ hasText: "cards-e2e.py" });
    await expect(graceCard.locator("[data-card-line]").nth(2)).toHaveText(
      "editor",
    );
    // Not the owner: no trash icon, but a same-size placeholder keeps the rows aligned.
    await expect(graceCard.getByRole("button", { name: /^Delete/ })).toHaveCount(0);
    expect((await graceCard.locator("[data-card-row]").boundingBox())!.height).toBe(ownerRowHeight);
    await graceCard.click();
    await grace.locator(".cm-line").first().click();
    await grace.keyboard.press("End");
    await grace.keyboard.type(" # grace");
    await expect(grace.locator(".save-saved")).toBeVisible();
  } finally {
    await graceContext.close();
  }
  await page.reload();
  await expect(card).toContainText("Last edited by Grace");

  await page
    .getByRole("button", { name: "Delete cards-e2e.py", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Type the document name to confirm")
    .fill("cards-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(card).toHaveCount(0);
});

test("deleting a document tells people who have it open that it was deleted", async ({ page, browser }) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("doomed-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  await page.locator(".cm-content").fill("x = 1");
  await expect(page.locator(".save-saved")).toBeVisible();
  const url = page.url();
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share document" });
  await share.getByLabel("Email to share with").fill("grace@example.com");
  await share.getByRole("button", { name: "Share", exact: true }).click();
  await share.getByRole("button", { name: "Done", exact: true }).click();

  const graceContext = await browser.newContext();
  try {
    const grace = await graceContext.newPage();
    await signIn(grace, "grace@example.com");
    await grace.goto(url);
    await expect(grace.locator(".cm-content")).toContainText("x = 1");

    await page.getByRole("link", { name: "Back to documents" }).click();
    await page.getByRole("button", { name: "Delete doomed-e2e.py", exact: true }).click();
    await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill("doomed-e2e.py");
    await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();

    await expect(grace.getByRole("alert")).toHaveText("This document was deleted by its owner.");
  } finally {
    await graceContext.close();
  }
});

test("the sort menu opens as the app's own white list and sorts by title", async ({ page }) => {
  await signIn(page, "demo@example.com");
  for (const title of ["zeta-sort.py", "alpha-sort.py"]) {
    await page.getByRole("button", { name: "+ New document" }).click();
    await page.getByRole("dialog").getByLabel("Title").fill(title);
    await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    await page.getByRole("link", { name: "Back to documents" }).click();
  }
  const sort = page.getByRole("combobox", { name: "Sort documents" });
  await expect(sort).toHaveText(/Last modified/);
  await sort.click();
  const list = page.getByRole("listbox");
  const cardBg = await page.evaluate(() => {
    const d = document.createElement("div");
    d.className = "bg-card";
    document.body.append(d);
    const c = getComputedStyle(d).backgroundColor;
    d.remove();
    return c;
  });
  await expect(list).toHaveCSS("background-color", cardBg);
  await list.getByRole("option", { name: "Title" }).click();
  await expect(sort).toHaveText(/Title/);
  const titles = await page.locator("[data-card-row] [data-card-line]").allTextContents();
  const mine = titles.filter((t) => t.endsWith("-sort.py"));
  expect(mine).toEqual(["alpha-sort.py", "zeta-sort.py"]);

  for (const title of ["zeta-sort.py", "alpha-sort.py"]) {
    await page.getByRole("button", { name: `Delete ${title}`, exact: true }).click();
    await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill(title);
    await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();
    await expect(page.getByRole("link").filter({ hasText: title })).toHaveCount(0);
  }
});

test("Demo menu: fail the next save, simulate run results, and a slow network", async ({ page, browser }) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("demo-tools-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.fill("print(1)");
  await expect(page.locator(".save-saved")).toBeVisible();
  // Demo tools live in the account menu, in a section that starts collapsed.
  const demo = {
    async click() {
      await page.getByRole("button", { name: "Demo User, account menu", exact: true }).click();
      const section = page.getByRole("menuitem", { name: "Demo tools" });
      if ((await section.getAttribute("aria-expanded")) !== "true") await section.click();
    },
  };

  // 1. Save failure and retry.
  await demo.click();
  await page.getByRole("menuitem", { name: "Fail the next save" }).click();
  await page.keyboard.press("Escape");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" # x");
  await expect(page.locator(".save-failed")).toBeVisible();
  await page.locator(".save-failed").getByRole("button", { name: "Retry" }).click();
  await expect(page.locator(".save-saved")).toBeVisible();

  // 2. Simulated run results (one run each), then back to normal.
  for (const [choice, message] of [
    ["Timeout", "The program was stopped after the 10 second limit."],
    ["Error exit", "The program exited with an error."],
    ["Sandbox failed", "The sandbox could not be started. Try again."],
  ] as const) {
    await demo.click();
    await page.getByRole("menuitemradio", { name: choice }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Run$/ }).click();
    await expect(page.getByRole("region", { name: "Output" })).toContainText(message);
  }
  await page.getByRole("button", { name: /Run$/ }).click();
  await expect(page.getByRole("region", { name: "Output" })).toContainText("[Local fixture] No code was executed.");

  // 3. Slow network: this window's edits reach others about 2 seconds late.
  const url = page.url();
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await signIn(other, "demo@example.com");
    await other.goto(url);
    await expect(other.locator(".cm-content")).toContainText("print(1) # x");
    await demo.click();
    await page.getByRole("menuitemcheckbox", { name: /Slow network/ }).click();
    await page.keyboard.press("Escape");
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type("Z");
    await page.waitForTimeout(1000);
    await expect(other.locator(".cm-content")).not.toContainText("# xZ");
    await expect(other.locator(".cm-content")).toContainText("# xZ", { timeout: 5000 });
  } finally {
    await otherContext.close();
  }

  await page.getByRole("link", { name: "Back to documents" }).click();
  await page.getByRole("button", { name: "Delete demo-tools-e2e.py", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill("demo-tools-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();
});

test("the comment pencil stays clickable when the selection ends at the bottom edge of the editor", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("pencil-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.fill(Array.from({ length: 30 }, (_, i) => `line_${i} = ${i}`).join("\n"));
  await expect(page.locator(".save-saved")).toBeVisible();
  // Scroll to the top, then select down to the last fully visible line, so the selection ends at
  // the editor's bottom edge.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(page.locator(".cm-line").first()).toHaveText("line_0 = 0");
  const host = (await page.locator(".editor-host").boundingBox())!;
  const lines = page.locator(".cm-line");
  // The line cut off by the editor's bottom edge: a pencil placed below it would be clipped.
  let last = 0;
  for (let i = 0; i < 30; i++) {
    const box = await lines.nth(i).boundingBox();
    if (!box) break;
    last = i;
    if (box.y + box.height > host.y + host.height) break; // cut off: top visible, bottom hidden
  }
  const top = (await lines.first().boundingBox())!;
  const bottom = (await lines.nth(last).boundingBox())!;
  await page.mouse.move(top.x + 2, top.y + 4);
  await page.mouse.down();
  await page.mouse.move(bottom.x + 60, bottom.y + 2, { steps: 5 });
  await page.mouse.up();
  const pencil = page.getByRole("button", { name: "Comment on selection" });
  await expect(pencil).toBeVisible();
  const p = (await pencil.boundingBox())!;
  expect(p.y).toBeGreaterThanOrEqual(host.y);
  expect(p.y + p.height).toBeLessThanOrEqual(host.y + host.height);
  expect(p.x + p.width).toBeLessThanOrEqual(host.x + host.width);
  await pencil.click({ timeout: 5000 });
  await expect(page.getByRole("region", { name: "Comments" }).getByLabel("New comment")).toBeVisible();

  await page.getByRole("link", { name: "Back to documents" }).click();
  await page.getByRole("button", { name: "Delete pencil-e2e.py", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill("pencil-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();
});

test("clicking a comment scrolls to its line; clicking a commented line opens and points to its comment", async ({ page }) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("navigate-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.fill(Array.from({ length: 80 }, (_, i) => `line_${i} = ${i}`).join("\n"));
  await expect(page.locator(".save-saved")).toBeVisible();

  // Comment on line_60 (select it with the keyboard).
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < 60; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+End");
  await page.getByRole("button", { name: "Comment on selection" }).click();
  const panel = page.getByRole("region", { name: "Comments" });
  await panel.getByLabel("New comment").fill("Look at line 60");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  const thread = panel.locator(".comment-thread");
  await expect(thread).toHaveCount(1);

  // Back to the top: the commented line is off screen.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  const line = page.locator(".cm-comment-line");
  await expect(line).not.toBeInViewport();
  await thread.getByText("Look at line 60").click(); // the comment text, not its reply box
  await expect(line).toContainText("line_60 = 60");
  await expect(line).toBeInViewport();
  // The clicked comment's lines get a blue bar instead of the yellow one.
  const active = page.locator(".cm-comment-line-active");
  await expect(active).toHaveCount(1);
  await expect(active).toContainText("line_60 = 60");
  const blue = await page.evaluate(() => {
    const d = document.createElement("div");
    d.className = "text-primary";
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  });
  expect(await active.evaluate((el) => getComputedStyle(el).boxShadow)).toContain(blue);

  // Close Comments, then click the commented line: Comments opens with that thread pointed out.
  await page.getByRole("radio", { name: "Comments", exact: true }).click();
  await expect(panel).toHaveCount(0);
  await line.click();
  await expect(panel).toBeVisible();
  await expect(thread).toHaveAttribute("aria-current", "true");
  await expect(thread).toBeInViewport();

  await page.getByRole("link", { name: "Back to documents" }).click();
  await page.getByRole("button", { name: "Delete navigate-e2e.py", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill("navigate-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();
});

test("restoring warns about comments it would detach, then resolves them automatically", async ({ page }) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("restore-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.fill("keep = 111");
  await expect(page.locator(".save-saved")).toBeVisible();
  const versions = page.getByRole("region", { name: "Versions" });
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await versions.getByRole("button", { name: "Save version", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Version label").fill("Only keep");
  await page.getByRole("dialog").getByRole("button", { name: "Save version", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await editor.fill("keep = 111\ngone = 222");
  await expect(page.locator(".save-saved")).toBeVisible();
  const panel = page.getByRole("region", { name: "Comments" });
  for (const [word, body] of [["111", "stays"], ["222", "goes away"]] as const) {
    await editor.getByText(word, { exact: true }).dblclick();
    await page.getByRole("button", { name: "Comment on selection" }).click();
    await panel.getByLabel("New comment").fill(body);
    await panel.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(panel.locator(".comment-thread").filter({ hasText: body })).toHaveCount(1);
  }

  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await versions.getByRole("button", { name: /^Only keep/ }).click();
  const banner = page.getByRole("region", { name: "Viewing a saved version" });
  await banner.getByRole("button", { name: "Restore this version" }).click();
  const warning = page.getByRole("dialog", { name: "Restore this version?" });
  await expect(warning).toContainText("1 comment");
  await expect(warning).toContainText("222");
  await expect(warning).not.toContainText("111");
  await warning.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(warning).toHaveCount(0);
  await expect(banner).toBeVisible(); // still viewing the version: nothing restored yet
  await expect(page.locator("pre.preview")).toHaveText("keep = 111");

  await banner.getByRole("button", { name: "Restore this version" }).click();
  await warning.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(banner).toHaveCount(0);
  await expect(editor).not.toContainText("gone");

  await page.getByRole("radio", { name: "Comments", exact: true }).click();
  const open = panel.locator(".comment-thread:not(.resolved)");
  await expect(open).toHaveCount(1);
  await expect(open).toContainText("stays");
  await panel.getByRole("button", { name: "Show resolved (1)" }).click();
  await expect(panel.locator(".comment-thread.resolved")).toContainText("goes away");

  await page.getByRole("link", { name: "Back to documents" }).click();
  await page.getByRole("button", { name: "Delete restore-e2e.py", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Type the document name to confirm").fill("restore-e2e.py");
  await page.getByRole("dialog").getByRole("button", { name: "Delete permanently", exact: true }).click();
});

test("top-bar menus: one open at a time, closed by outside clicks and Escape", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("link").filter({ hasText: "hello.py" }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  const trigger = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const account = page.getByRole("button", {
    name: "Demo User, account menu",
    exact: true,
  });
  const openMenus = page.getByRole("menu");

  await expect(account).toContainText("Demo User");
  await expect(trigger("Demo")).toHaveCount(0); // demo tools moved into the account menu
  await account.click();
  await expect(account).toHaveAttribute("aria-expanded", "true");
  await expect(openMenus).toHaveCount(1);

  await page.locator(".cm-content").click();
  await expect(openMenus).toHaveCount(0);

  // Demo tools: a collapsed section between the settings and Sign out; it expands in place.
  await account.click();
  const demoTools = page.getByRole("menuitem", { name: "Demo tools" });
  await expect(demoTools).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("menuitem", { name: "Go offline" })).toHaveCount(0);
  const fontRow = await page.getByRole("menuitem", { name: "Larger font" }).boundingBox();
  const signOutRow = await page.getByRole("menuitem", { name: "Sign out", exact: true }).boundingBox();
  const demoRow = await demoTools.boundingBox();
  expect(fontRow!.y).toBeLessThan(demoRow!.y);
  expect(demoRow!.y).toBeLessThan(signOutRow!.y);
  await demoTools.click();
  await expect(demoTools).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("menuitem", { name: "Go offline" }).click();
  await expect(page.locator(".conn-disconnected")).toBeVisible();
  await account.click();
  await page.getByRole("menuitem", { name: "Demo tools" }).click();
  await page.getByRole("menuitem", { name: "Reconnect" }).click();
  await expect(page.locator(".conn-connected")).toBeVisible();

  // Account menu: identity, settings (dark mode switch, font size), Sign out. Settings keep it open.
  await account.click();
  await expect(openMenus).toContainText("demo@example.com");
  const darkMode = page.getByRole("menuitemcheckbox", { name: "Dark mode" });
  const wasDark = (await darkMode.getAttribute("aria-checked")) === "true";
  await darkMode.click();
  await expect(darkMode).toHaveAttribute("aria-checked", String(!wasDark));
  await expect(page.locator("html")).toHaveAttribute(
    "data-theme",
    wasDark ? "light" : "dark",
  );
  const larger = page.getByRole("menuitem", { name: "Larger font" });
  const sizeLabel = openMenus.locator('[aria-live="polite"]');
  await expect(sizeLabel).toHaveText("M"); // the size letter only, no pixel number
  await larger.click();
  await larger.click();
  await expect(sizeLabel).toHaveText("XL");
  await expect(larger).toHaveAttribute("data-disabled", "");
  await expect(page.locator(".cm-editor")).toHaveCSS("font-size", "18px");
  await page.getByRole("menuitem", { name: "Smaller font" }).click();
  await expect(page.locator(".cm-editor")).toHaveCSS("font-size", "16px");
  await expect(
    page.getByRole("menuitem", { name: "Sign out", exact: true }),
  ).toBeVisible();
  await expect(openMenus).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(openMenus).toHaveCount(0);
  await expect(account).toBeFocused();

  // Share opens a modal dialog, which hides the rest of the page from the accessibility tree,
  // so the closed menu is checked in the DOM rather than by role.
  await account.click();
  await trigger("Share").click();
  await expect(
    page.getByRole("dialog", { name: "Share document" }),
  ).toBeVisible();
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
});

test("output sits under the editor, collapses, and resizes by dragging", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  const editorBox = page.locator(".editor-host");
  const output = page.getByRole("region", { name: "Output" });
  const toggle = output.getByRole("button", { name: "Output" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const [e, o] = [await editorBox.boundingBox(), await output.boundingBox()];
  expect(o!.y).toBeGreaterThan(e!.y + e!.height);

  const handle = page.getByRole("separator", { name: "Resize output" });
  const before = o!.height;
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y - 100, { steps: 5 });
  await page.mouse.up();
  expect((await output.boundingBox())!.height).toBeGreaterThan(before + 80);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(handle).toHaveCount(0);
  await expect(output.getByText("Run creates a sample result")).toHaveCount(0);
  await page.getByRole("button", { name: /Run$/ }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    output.getByText("[Local fixture] No code was executed.", { exact: false }),
  ).toBeVisible();
});

test("side panel: Versions and Comments icon tabs stay in the rail, the open one is checked, at most one open", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  const versionsTab = page.getByRole("radio", { name: "Versions", exact: true });
  const commentsTab = page.getByRole("radio", { name: "Comments", exact: true });
  const versions = page.getByRole("region", { name: "Versions" });
  const comments = page.getByRole("region", { name: "Comments" });
  const editorBox = page.locator(".editor-host");
  const rail = page.getByRole("radiogroup", { name: "Side panels" }).getByRole("radio");

  // Both icon tabs are always in the rail, and both start closed.
  await expect(rail).toHaveCount(2);
  await expect(versionsTab).toHaveAttribute("aria-checked", "false");
  await expect(commentsTab).toHaveAttribute("aria-checked", "false");
  await expect(versions).toHaveCount(0);
  await expect(comments).toHaveCount(0);
  await expect(versionsTab).toHaveText("");
  await expect(page.getByRole("separator", { name: "Resize versions" })).toHaveCount(0);

  await commentsTab.click();
  await expect(comments).toBeVisible();
  await expect(commentsTab).toHaveAttribute("aria-checked", "true");
  const c = (await comments.boundingBox())!;
  const e = (await editorBox.boundingBox())!;
  expect(c.x).toBeGreaterThan(e.x + e.width);

  // Opening Versions closes Comments.
  await versionsTab.click();
  await expect(versions).toBeVisible();
  await expect(comments).toHaveCount(0);
  await expect(versions.getByRole("list", { name: "Saved versions" })).toBeVisible();
  await expect(versions.getByRole("button", { name: /^Current/ })).toHaveAttribute("aria-current", "true");
  await expect(commentsTab).toHaveText("");
  await expect(versionsTab).toHaveAttribute("aria-checked", "true");
  await expect(commentsTab).toHaveAttribute("aria-checked", "false");

  // Both can be collapsed: only the two icon tabs remain and the editor widens.
  const narrow = (await editorBox.boundingBox())!.width;
  await versions.getByRole("button", { name: "Collapse Versions" }).click();
  await expect(versions).toHaveCount(0);
  await expect(comments).toHaveCount(0);
  await expect(versionsTab).toHaveAttribute("aria-checked", "false");
  await expect(commentsTab).toHaveAttribute("aria-checked", "false");
  expect((await editorBox.boundingBox())!.width).toBeGreaterThan(narrow + 200);

  await expect(rail).toHaveCount(2);
  await commentsTab.click();
  await expect(comments).toContainText("No comments yet");
  await commentsTab.click(); // clicking the checked tab collapses it too
  await expect(comments).toHaveCount(0);
});

test("comments: anchored threads, replies, author-only edits, resolve/reopen, roles and the version filter", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("comments-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  const editor = page.locator(".cm-content");
  await editor.fill("value = compute()\nprint(value)");
  await expect(page.locator(".save-saved")).toBeVisible();
  const documentUrl = page.url();

  const panel = page.getByRole("region", { name: "Comments" });
  const versions = page.getByRole("region", { name: "Versions" });
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await versions
    .getByRole("button", { name: "Save version", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Version label")
    .fill("Before comments");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Save version", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Share", exact: true }).click();
  const share = page.getByRole("dialog", { name: "Share document" });
  for (const [email, name, role] of [
    ["outsider@example.com", "Outsider", "commenter"],
    ["linus@example.com", "Linus", "viewer"],
  ]) {
    await share.getByLabel("Email to share with").fill(email);
    await share.getByRole("button", { name: "Share", exact: true }).click();
    await pick(share.getByLabel(`Role for ${name}`), role);
    await expect(share.getByLabel(`Role for ${name}`)).toHaveText(LABELS[role]);
  }
  await share.getByRole("button", { name: "Done", exact: true }).click();

  // A bordered pencil appears next to a selection; clicking it opens Comments with a draft.
  const pencil = page.getByRole("button", { name: "Comment on selection" });
  await expect(pencil).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add comment" })).toHaveCount(0);
  await editor
    .locator(".cm-line")
    .first()
    .getByText("compute", { exact: true })
    .dblclick();
  await expect(pencil).toBeVisible();
  const primary = await page.evaluate(() => {
    const d = document.createElement("div");
    d.className = "text-primary";
    document.body.append(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  });
  await expect(pencil).toHaveCSS("border-top-color", primary);
  await pencil.click();
  await expect(panel).toBeVisible();
  await panel.getByLabel("New comment").fill("Why compute here?");
  await panel.getByRole("button", { name: "Comment", exact: true }).click();
  const thread = panel.locator(".comment-thread");
  await expect(thread).toHaveCount(1);
  // Attached threads show no quote preview; the commented line itself is highlighted, whole line.
  await expect(thread.locator(".comment-quote")).toHaveCount(0);
  await expect(page.locator(".cm-comment-line")).toHaveCount(1);
  await expect(page.locator(".cm-line").first()).toHaveClass(/cm-comment-line/); // line 1, whole line
  // Each message has a small avatar (initial, in the author's presence color) left of the name.
  await expect(thread.locator("[data-avatar]").first()).toHaveText("D");
  // Highlights do not depend on the Comments panel: after a reload (panels start closed) they show.
  await page.reload();
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".cm-line").first()).toHaveClass(/cm-comment-line/); // line 1, whole line
  await page.getByRole("radio", { name: "Comments", exact: true }).click();

  const commenterContext = await browser.newContext();
  const viewerContext = await browser.newContext();
  try {
    const commenter = await commenterContext.newPage();
    await signIn(commenter, "outsider@example.com");
    await commenter.goto(documentUrl);
    await expect(
      commenter.getByText("You can comment but not edit.", { exact: false }),
    ).toBeVisible();
    await commenter.locator(".cm-content").click();
    await commenter.keyboard.type("unauthorized edit");
    await commenter.locator(".cm-line").first().getByText("compute", { exact: true }).dblclick();
    await expect(commenter.getByRole("button", { name: "Comment on selection" })).toBeVisible();
    await expect(commenter.locator(".cm-content")).not.toContainText(
      "unauthorized",
    );
    await expect(
      commenter.getByRole("button", { name: /Run$/ }),
    ).toBeDisabled();
    const cPanel = commenter.getByRole("region", { name: "Comments" });
    await commenter
      .getByRole("radio", { name: "Versions", exact: true })
      .click();
    await expect(
      commenter.getByRole("region", { name: "Versions" }),
    ).toBeVisible();
    await expect(
      commenter.getByRole("button", { name: "Save version", exact: true }),
    ).toHaveCount(0);
    await commenter
      .getByRole("radio", { name: "Comments", exact: true })
      .click();
    const cThread = cPanel.locator(".comment-thread");
    await expect(cThread).toContainText("Why compute here?");
    await cThread.getByLabel("Reply").fill("Because it is cached.");
    await cThread.getByRole("button", { name: "Reply", exact: true }).click();
    await expect(thread).toContainText("Because it is cached."); // reaches the owner live

    // Only authors edit: each side has exactly one edit button, on its own comment.
    await expect(
      cThread.getByRole("button", { name: "Edit your comment" }),
    ).toHaveCount(1);
    await expect(
      thread.getByRole("button", { name: "Edit your comment" }),
    ).toHaveCount(1);
    await thread.getByRole("button", { name: "Edit your comment" }).click();
    await thread
      .getByLabel("Edit comment text")
      .fill("Why call compute() here?");
    await thread.getByRole("button", { name: "Save", exact: true }).click();
    await expect(thread).toContainText("Why call compute() here?");
    await expect(thread).toContainText("(edited)");
    await expect(thread.getByRole("button", { name: /^Delete/ })).toHaveCount(
      0,
    );

    await cThread.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(cThread).toHaveCount(0);
    await expect(thread).toHaveCount(0);
    await expect(page.locator(".cm-comment-line")).toHaveCount(0);
    await panel.getByRole("button", { name: "Show resolved (1)" }).click();
    const resolved = panel.locator(".comment-thread.resolved");
    await expect(resolved).toContainText("Resolved by Outsider");
    await expect(resolved).toContainText("Deletes in 30 days");
    await resolved.getByRole("button", { name: "Reopen", exact: true }).click();
    await expect(panel.locator(".comment-thread:not(.resolved)")).toHaveCount(
      1,
    );
    await expect(page.locator(".cm-line").first()).toHaveClass(/cm-comment-line/); // line 1, whole line

    const viewer = await viewerContext.newPage();
    await signIn(viewer, "linus@example.com");
    await viewer.goto(documentUrl);
    await expect(viewer.locator(".cm-content")).toBeVisible();
    await expect(viewer.getByRole("region", { name: "Comments" })).toHaveCount(
      0,
    );
    // Versions are a separate section, so viewers can still browse them (read-only).
    await expect(
      viewer.getByRole("radio", { name: "Comments", exact: true }),
    ).toHaveCount(0);
    await viewer.locator(".cm-line").first().getByText("compute", { exact: true }).dblclick();
    await expect(viewer.getByRole("button", { name: "Comment on selection" })).toHaveCount(0);
    await viewer.getByRole("radio", { name: "Versions", exact: true }).click();
    const vVersions = viewer.getByRole("region", { name: "Versions" });
    await vVersions.getByRole("button", { name: /^Before comments/ }).click();
    await expect(viewer.locator("pre.preview")).toHaveText(
      "value = compute()\nprint(value)",
    );
    await expect(
      viewer.getByRole("button", { name: "Restore this version" }),
    ).toHaveCount(0);
    await expect(
      viewer.getByRole("button", { name: "Save version", exact: true }),
    ).toHaveCount(0);
  } finally {
    await commenterContext.close();
    await viewerContext.close();
  }

  // The version was saved before any comment, so it shows none; current shows the thread again.
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  const beforeComments = versions.getByRole("button", { name: /^Before comments/ });
  await expect(beforeComments).toContainText(/\d{2}\/\d{2}\/\d{4}, \d{1,2}:\d{2}/); // numeric date and time it was saved
  await beforeComments.click();
  await expect(beforeComments).toHaveAttribute("aria-current", "true");
  // Collapsing and reopening Versions while viewing keeps the full list and the selection.
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await expect(versions).toHaveCount(0);
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await expect(beforeComments).toHaveAttribute("aria-current", "true");
  // The read-only notice and its actions sit in a bar above both the code and the side panel.
  const banner = page.getByRole("region", { name: "Viewing a saved version" });
  await expect(banner).toContainText("Before comments");
  await expect(banner).toContainText("read-only");
  await expect(versions.getByRole("button", { name: "Back to current" })).toHaveCount(0);
  const bannerBox = (await banner.boundingBox())!;
  for (const below of [page.locator("pre.preview"), versions]) {
    expect((await below.boundingBox())!.y).toBeGreaterThan(bannerBox.y + bannerBox.height - 1);
  }
  await expect(banner.getByRole("button", { name: "Restore this version" })).toBeVisible();
  await expect(page.locator("pre.preview")).toHaveText(
    "value = compute()\nprint(value)",
  );
  await page.getByRole("radio", { name: "Comments", exact: true }).click();
  await expect(panel).toContainText("Showing comments as of Before comments");
  await expect(panel).toContainText("No comments at this version.");
  await banner.getByRole("button", { name: "Back to current", exact: true }).click();
  await expect(banner).toHaveCount(0);
  await expect(panel.locator(".comment-thread")).toHaveCount(1);

  // A version saved after the comment highlights the commented code in its read-only preview.
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  await versions.getByRole("button", { name: "Save version", exact: true }).click();
  await page.getByRole("dialog").getByLabel("Version label").fill("With comment");
  await page.getByRole("dialog").getByRole("button", { name: "Save version", exact: true }).click();
  await versions.getByRole("button", { name: /^With comment/ }).click();
  await expect(page.locator("pre.preview .comment-line")).toHaveText("value = compute()");
  await page
    .getByRole("region", { name: "Viewing a saved version" })
    .getByRole("button", { name: "Back to current", exact: true })
    .click();
  await page.getByRole("radio", { name: "Comments", exact: true }).click();

  // Deleting the anchored text detaches the thread but keeps it, with its quote.
  await page.locator(".cm-content").fill('print("rewritten")');
  await expect(panel.locator(".comment-thread")).toContainText(
    "Original text deleted",
  );
  await expect(panel.locator(".comment-quote")).toHaveText("compute"); // detached threads keep their quote
  // Detached threads have nothing to scroll to, so they are not clickable.
  const detached = panel.locator(".comment-thread").filter({ hasText: "Original text deleted" });
  await expect(detached).toHaveCSS("cursor", "auto");
  await detached.getByText("Why call compute() here?").click();
  await expect(detached).not.toHaveAttribute("aria-current", "true");

  await page.getByRole("link", { name: "Back to documents" }).click();
  await page
    .getByRole("button", { name: "Delete comments-e2e.py", exact: true })
    .click();
  await page
    .getByRole("dialog")
    .getByLabel("Type the document name to confirm")
    .fill("comments-e2e.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(
    page.getByRole("link").filter({ hasText: "comments-e2e.py" }),
  ).toHaveCount(0);
});

test("only the owner can delete a document, after typing its name to confirm", async ({
  page,
  browser,
}) => {
  const editorContext = await browser.newContext();
  try {
    const editor = await editorContext.newPage();
    await signIn(editor, "grace@example.com");
    await expect(
      editor.getByRole("link").filter({ hasText: "hello.py" }),
    ).toBeVisible();
    await expect(editor.getByRole("button", { name: /^Delete / })).toHaveCount(
      0,
    );
  } finally {
    await editorContext.close();
  }

  await signIn(page, "demo@example.com");
  await page.getByRole("button", { name: "+ New document" }).click();
  await page.getByRole("dialog").getByLabel("Title").fill("delete-me.py");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create", exact: true })
    .click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("link", { name: "Back to documents" }).click();

  const card = page.getByRole("link").filter({ hasText: "delete-me.py" });
  const del = page.getByRole("button", {
    name: "Delete delete-me.py",
    exact: true,
  });
  await del.click();
  const dialog = page.getByRole("dialog", { name: "Delete document" });
  await expect(dialog).toContainText("comments");
  await expect(dialog).toContainText("cannot be undone");
  const confirm = dialog.getByRole("button", {
    name: "Delete permanently",
    exact: true,
  });
  await expect(confirm).toBeDisabled();
  await dialog
    .getByLabel("Type the document name to confirm")
    .fill("delete-me");
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();

  await del.click();
  await dialog
    .getByLabel("Type the document name to confirm")
    .fill("delete-me.py");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Documents", exact: true }),
  ).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("the current line is gray only when nothing is selected", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  const active = page.locator(".cm-activeLine");
  await page.locator(".cm-line").first().click();
  await expect(active).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(active).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.keyboard.press("ArrowRight"); // collapses the selection
  await expect(active).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

test("downloads live in the Versions list: current or any saved version, after confirming", async ({
  page,
}) => {
  await signIn(page, "demo@example.com");
  await page.getByRole("link").filter({ hasText: "hello.py" }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  // Moved out of the header.
  await expect(page.getByRole("button", { name: "Download .py", exact: true })).toHaveCount(0);
  await page.getByRole("radio", { name: "Versions", exact: true }).click();
  const list = page.getByRole("list", { name: "Saved versions" });
  const confirm = page.getByRole("dialog", { name: "Download file" });

  await list.getByRole("button", { name: "Download Current", exact: true }).click();
  await expect(confirm).toContainText("hello.py");
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toHaveCount(0);

  await list.getByRole("button", { name: "Download Current", exact: true }).click();
  let download = page.waitForEvent("download");
  await confirm.getByRole("button", { name: "Download", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("hello.py");
  await expect(confirm).toHaveCount(0);

  // A saved version downloads its own text, named after the version.
  await list.getByRole("button", { name: "Download Initial example", exact: true }).click();
  await expect(confirm).toContainText("hello-initial-example.py");
  download = page.waitForEvent("download");
  await confirm.getByRole("button", { name: "Download", exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("hello-initial-example.py");
  const { readFile } = await import("node:fs/promises");
  expect(await readFile((await file.path())!, "utf8")).toBe('print("Hello from the local demo")\n');
});

test("a shared document link opens that document after signing in", async ({
  page,
}) => {
  await page.goto("/#/doc/doc_demo");
  await page.getByLabel("Email", { exact: true }).fill("grace@example.com");
  await page.getByLabel("Password", { exact: true }).fill("demo-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/#\/doc\/doc_demo$/);
  await expect(page.locator(".cm-content")).toBeVisible();
});

test("local registration is disabled and an outsider cannot open the seeded document", async ({
  page,
}) => {
  // With registration off there is nothing to switch to: no Sign in / Create account tabs, one Sign in button.
  await page.goto("/");
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(1);
  await expect(page.getByText("Write and run Python together", { exact: false })).toHaveCount(0);
  await page.goto("/");
  await expect(
    page.getByRole("tab", { name: "Create account", exact: true }),
  ).toHaveCount(0);
  await signIn(page, "outsider@example.com");
  await expect(
    page.getByText("No documents yet.", { exact: false }),
  ).toBeVisible();
  await page.goto("/#/doc/doc_demo");
  // D-46: the same answer for a missing or forbidden document, with a way to ask for access.
  await expect(page.getByRole("alert")).toHaveText("This document doesn't exist or you don't have access.");
  await expect(page.getByRole("button", { name: "Request access" })).toBeVisible();
});

test("someone without access requests it from the link, and the owner approves or denies it in Share (D-46)", async ({
  page,
  browser,
}) => {
  await signIn(page, "demo@example.com");
  const open = async (title: string) => {
    await page.getByRole("button", { name: "+ New document" }).click();
    await page.getByRole("dialog").getByLabel("Title").fill(title);
    await page.getByRole("dialog").getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.locator(".cm-content")).toBeVisible();
    return page.url().split("#")[1];
  };
  const deniedDoc = await open("request-denied.py");
  await page.getByRole("link", { name: "Back to documents" }).click();
  const approvedDoc = await open("request-approved.py");

  const outsider = await (await browser.newContext()).newPage();
  await signIn(outsider, "outsider@example.com");
  const ask = async (path: string, message: string) => {
    await outsider.goto(`http://127.0.0.1:5174/#${path}`);
    await expect(outsider.getByRole("alert")).toHaveText("This document doesn't exist or you don't have access.");
    await outsider.getByLabel("Message to the owner (optional)").fill(message);
    await outsider.getByRole("button", { name: "Request access" }).click();
    await expect(outsider.getByText("Request sent", { exact: false })).toBeVisible();
  };
  await ask(deniedDoc, "Can I see this?");

  // Owner: the Share button counts pending requests; the list sits below the people and above Copy link.
  await page.goto(`http://127.0.0.1:5174/#${deniedDoc}`);
  await expect(page.getByRole("button", { name: "Share (1 request)" })).toBeVisible();
  await page.getByRole("button", { name: "Share (1 request)" }).click();
  const dialog = page.getByRole("dialog");
  const request = dialog.getByRole("listitem").filter({ hasText: "outsider@example.com" });
  await expect(request).toContainText("Can I see this?");
  await request.getByRole("button", { name: "Deny" }).click();
  await expect(dialog.getByText("outsider@example.com")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();

  await ask(approvedDoc, "Please add me");
  await page.goto(`http://127.0.0.1:5174/#${approvedDoc}`);
  await page.getByRole("button", { name: "Share (1 request)" }).click();
  const people = await dialog.getByRole("list", { name: "People with access" }).boundingBox();
  const requests = await dialog.getByRole("list", { name: "Access requests" }).boundingBox();
  const copy = await dialog.getByRole("button", { name: "Copy link" }).boundingBox();
  expect(people!.y).toBeLessThan(requests!.y);
  expect(requests!.y).toBeLessThan(copy!.y);
  const pending = dialog.getByRole("list", { name: "Access requests" }).getByRole("listitem");
  await pick(pending.getByRole("combobox", { name: "Role for Outsider" }), "commenter");
  await pending.getByRole("button", { name: "Approve" }).click();
  await expect(dialog.getByRole("list", { name: "Access requests" })).toHaveCount(0);
  await expect(dialog.getByRole("list", { name: "People with access" })).toContainText("outsider@example.com");

  // The requester's waiting page opens the document by itself, with the approved role.
  await expect(outsider.locator(".cm-content")).toBeVisible({ timeout: 15000 });
  await expect(outsider.getByText("You can comment but not edit", { exact: false })).toBeVisible();
});


test("on a narrow screen, Versions and Comments are collapsed windows under the editor that open and resize like Output", async ({
  page,
}) => {
  await page.setViewportSize({ width: 600, height: 950 });
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await expect(page.getByRole("group", { name: "Side panels" })).toHaveCount(0); // no icon rail here

  const versions = page.getByRole("region", { name: "Versions" });
  const comments = page.getByRole("region", { name: "Comments" });
  const versionsToggle = versions.getByRole("button", { name: "Versions", exact: true });
  const commentsToggle = comments.getByRole("button", { name: "Comments", exact: true });
  await expect(versionsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(commentsToggle).toHaveAttribute("aria-expanded", "false");

  // Order top to bottom: editor, Versions, Comments, Output.
  const editor = (await page.locator(".editor-host").boundingBox())!;
  const v = (await versions.boundingBox())!;
  const c = (await comments.boundingBox())!;
  const o = (await page.getByRole("region", { name: "Output" }).boundingBox())!;
  expect(v.y).toBeGreaterThan(editor.y + editor.height);
  expect(c.y).toBeGreaterThan(v.y);
  expect(o.y).toBeGreaterThan(c.y);

  await versionsToggle.click();
  await expect(versionsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(versions.getByRole("button", { name: /^Current/ })).toBeVisible();
  const handle = page.getByRole("separator", { name: "Resize Versions" });
  const before = (await versions.boundingBox())!.height;
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y - 100, { steps: 5 });
  await page.mouse.up();
  expect((await versions.boundingBox())!.height).toBeGreaterThan(before + 80);

  // One open at a time, like the rail on wide screens.
  await commentsToggle.click();
  await expect(commentsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(versionsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(handle).toHaveCount(0);
  await expect(page.getByRole("separator", { name: "Resize Comments" })).toBeVisible();
  await commentsToggle.click();
  await expect(commentsToggle).toHaveAttribute("aria-expanded", "false");
});

test("a finished run shows the program's own time and the total time since Run was clicked", async ({ page }) => {
  await signIn(page, "demo@example.com");
  await page.getByText("hello.py", { exact: true }).click();
  await expect(page.locator(".cm-content")).toBeVisible();
  await page.getByRole("button", { name: /Run$/ }).click();
  const output = page.getByRole("region", { name: "Output" });
  await expect(output.getByText("[Local fixture] No code was executed.", { exact: false })).toBeVisible();
  const timing = output.getByTitle(/Program time.*total time/);
  await expect(timing).toHaveText(/^ran in \d+\.\ds · \d+\.\ds total$/);
  const [ran, total] = ((await timing.textContent()) ?? "").match(/\d+\.\d/g)!.map(Number);
  expect(total).toBeGreaterThanOrEqual(ran);
});
