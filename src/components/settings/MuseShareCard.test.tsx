import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MuseShareCard } from "./MuseShareCard";

const text = "https://wine.nibo.sh/muse.txt　ここからワインアプリを登録して";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("共有先に URL と依頼文を一つのテキストとして渡す", () => {
	const share = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { share });
	render(<MuseShareCard />);
	fireEvent.click(screen.getByRole("button", { name: "共有" }));
	expect(share).toHaveBeenCalledWith({ text });
	expect(screen.getByRole("link").getAttribute("href")).toBe("/muse.txt");
});

it("共有できないときも同じ文面をコピーできる", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", {
		share: vi.fn(),
		canShare: () => false,
		clipboard: { writeText },
	});
	render(<MuseShareCard />);
	expect(screen.queryByRole("button", { name: "共有" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "文章をコピー" }));
	expect(writeText).toHaveBeenCalledWith(text);
	expect((await screen.findByRole("status")).textContent).toContain(
		"コピーしました",
	);
});

it("クリップボードが使えない場合は手動コピーを案内する", async () => {
	vi.stubGlobal("navigator", {});
	render(<MuseShareCard />);
	fireEvent.click(screen.getByRole("button", { name: "文章をコピー" }));
	expect(screen.getByRole("status").textContent).toContain("選択");
	expect(screen.getByText(text, { normalizer: (s) => s })).toBeTruthy();
});

it("OS が共有を拒否した場合はコピーを案内し、自動で上書きしない", async () => {
	const writeText = vi.fn();
	vi.stubGlobal("navigator", {
		share: vi
			.fn()
			.mockRejectedValue(
				new DOMException("Permission denied", "NotAllowedError"),
			),
		clipboard: { writeText },
	});
	render(<MuseShareCard />);
	fireEvent.click(screen.getByRole("button", { name: "共有" }));
	expect((await screen.findByRole("status")).textContent).toContain("コピー");
	expect(writeText).not.toHaveBeenCalled();
});
