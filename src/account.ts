/** The button in the header that says who is signed in, and the dialog it opens to sign in or out. */

import { on_session_change, sign_in, sign_out, SignInError, signed_in_user } from "./auth.js";

const by_id = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function render(): void {
    const user = signed_in_user();
    const button = by_id<HTMLButtonElement>("account_btn");
    button.textContent = user ? user.login : "Sign in";
    if (user) {
        const avatar = new Image(20, 20);
        avatar.src = `https://avatars.githubusercontent.com/u/${user.id}?s=40`;
        avatar.alt = "";
        button.prepend(avatar);
    }
    by_id("account_title").textContent = user ? "Signed in to GitHub" : "Sign in to GitHub";
    by_id("sign_in_form").hidden = user !== null;
    by_id("signed_in").hidden = user === null;
    const link = by_id<HTMLAnchorElement>("account_link");
    link.textContent = user?.login ?? "";
    link.href = `https://github.com/${user?.login ?? ""}`;
}

export function init_account(): void {
    const dialog = by_id<HTMLDialogElement>("account_dialog");
    const form = by_id<HTMLFormElement>("sign_in_form");
    const token = by_id<HTMLInputElement>("token");
    const problem = by_id("sign_in_problem");
    const submit = by_id<HTMLButtonElement>("sign_in_btn");

    by_id("account_btn").addEventListener("click", () => dialog.showModal());
    by_id("account_close_btn").addEventListener("click", () => dialog.close());
    // On the backdrop, which counts as the dialog itself
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => {
        // Not to be found there by whoever opens it next
        form.reset();
        problem.textContent = "";
    });
    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        problem.textContent = "";
        submit.disabled = true;
        try {
            await sign_in(token.value, by_id<HTMLInputElement>("stay_signed_in").checked ? "local" : "session");
            dialog.close();
        } catch (error) {
            if (!(error instanceof SignInError)) throw error;
            problem.textContent = error.message;
        } finally {
            submit.disabled = false;
        }
    });
    by_id("sign_out_btn").addEventListener("click", () => {
        sign_out();
        dialog.close();
    });
    on_session_change(render);
    render();
}
