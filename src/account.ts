/** The button in the header that says who is signed in, and the dialog it opens to sign in or out. */

import {
    is_session_kept,
    on_session_change,
    sign_in,
    sign_in_with_github,
    sign_out,
    SignInError,
    signed_in_user,
} from "./auth.js";
import { begin, is_available, type Returned } from "./github-sign-in.js";
import type { Kept } from "./storage.js";

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function render(): void {
    const user = signed_in_user();
    const button = by_id<HTMLButtonElement>("account_btn");
    button.classList.toggle("is-signed-in", user !== null);
    if (user) {
        const avatar = new Image(20, 20);
        avatar.src = `https://avatars.githubusercontent.com/u/${user.id}?s=40`;
        avatar.alt = "";
        const name = document.createElement("span");
        name.textContent = user.login;
        button.replaceChildren(avatar, name);
        // The name is left out on a narrow screen
        button.setAttribute("aria-label", `Signed in as ${user.login}`);
        button.title = user.login;
    } else {
        button.textContent = "Sign in";
        button.removeAttribute("aria-label");
        button.title = "";
    }
    by_id("account_title").textContent = user ? "Signed in to GitHub" : "Sign in to GitHub";
    by_id("sign_in").hidden = user !== null;
    by_id("signed_in").hidden = user === null;
    const link = by_id<HTMLAnchorElement>("account_link");
    link.textContent = user?.login ?? "";
    link.href = `https://github.com/${user?.login ?? ""}`;
    by_id("session_note").textContent =
        user && !is_session_kept() ? "This browser keeps nothing for the page, so only until you leave it." : "";
}

/** Wires up the button and the dialog, and goes on with signing in whoever is back from GitHub. */
export function init_account(returned: Returned | "refused" | null): void {
    const dialog = by_id<HTMLDialogElement>("account_dialog");
    const form = by_id<HTMLFormElement>("sign_in_form");
    const token = by_id<HTMLInputElement>("token");
    const problem = by_id("sign_in_problem");
    const submit = by_id<HTMLButtonElement>("sign_in_btn");
    const github = by_id<HTMLButtonElement>("github_btn");
    const details = by_id<HTMLDetailsElement>("token_details");
    const stays = by_id<HTMLInputElement>("stay_signed_in");
    const chosen = (): Kept => (stays.checked ? "local" : "session");
    // A token is the other way where there is a button, and the only one where there is not
    github.hidden = !is_available();
    details.classList.toggle("is-only-way", !is_available());
    let attempt: AbortController | null = null;

    const open = () => {
        details.open = !is_available();
        dialog.showModal();
        (is_available() ? github : token).focus();
    };
    by_id("account_btn").addEventListener("click", open);
    by_id("account_close_btn").addEventListener("click", () => dialog.close());
    // On the backdrop, which counts as the dialog itself, if the press began there, too
    const is_beside = (event: MouseEvent): boolean => {
        const { left, right, top, bottom } = dialog.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        return event.target === dialog && (x < left || x > right || y < top || y > bottom);
    };
    let began_beside = false;
    dialog.addEventListener("mousedown", (event) => {
        began_beside = is_beside(event);
    });
    dialog.addEventListener("click", (event) => {
        if (began_beside && is_beside(event)) dialog.close();
    });

    /** Leaves nothing of a token that was typed in or is being tried. */
    function clear(): void {
        attempt?.abort();
        attempt = null;
        form.reset();
        stays.checked = false;
        github.disabled = false;
        problem.textContent = "";
        submit.disabled = false;
    }
    dialog.addEventListener("close", clear);
    window.addEventListener("pagehide", clear);

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        problem.textContent = "";
        submit.disabled = true;
        const current = (attempt = new AbortController());
        try {
            await sign_in(token.value, chosen(), current.signal);
            // Open still, to say that it will not last
            if (attempt === current && is_session_kept()) dialog.close();
        } catch (error) {
            if (!(error instanceof SignInError)) throw error;
            if (attempt !== current) return;
            problem.textContent = error.message;
            submit.disabled = false;
            token.focus();
        }
    });
    github.addEventListener("click", async () => {
        problem.textContent = "";
        github.disabled = true;
        const address = await begin(chosen());
        if (address) window.location.assign(address);
        else {
            problem.textContent = "This browser keeps nothing for the page, which signing in with GitHub needs.";
            github.disabled = false;
        }
    });
    by_id("sign_out_btn").addEventListener("click", () => {
        sign_out();
        dialog.close();
    });
    on_session_change(render);
    render();
    if (returned && returned !== "refused") void finish(returned);

    /** Signs in whoever is back from GitHub, and says so if it does not work. */
    async function finish(from_github: Returned): Promise<void> {
        const button = by_id<HTMLButtonElement>("account_btn");
        if (!signed_in_user()) button.textContent = "Signing in…";
        button.disabled = true;
        try {
            await sign_in_with_github(from_github);
            if (from_github.go_on_to) window.location.replace(from_github.go_on_to);
        } catch (error) {
            if (!(error instanceof SignInError)) throw error;
            render();
            open();
            problem.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    }
}
