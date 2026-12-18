// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Chainframe} from "../src/Chainframe.sol";

/// The few forge cheatcodes these tests need, so the repo needs no forge-std install.
interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert(bytes calldata) external;
}

contract ChainframeTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Chainframe frame;
    uint256 id;

    // ── cf/1 builders (mirror src/bytecode.ts) ──
    function s(string memory text) internal pure returns (bytes memory) {
        return abi.encodePacked(uint16(bytes(text).length), text);
    }

    function blk(string memory bid, bytes memory node) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0xCF), uint8(1), uint8(0), s(bid), node);
    }

    function text(string memory t) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0x03), uint8(0), s(t));
    }

    function card(string memory title, bytes memory kids, uint8 n) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0x02), s(title), n, kids);
    }

    function contains(string memory hay, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(hay);
        bytes memory n = bytes(needle);
        if (n.length > h.length) return false;
        for (uint256 i = 0; i + n.length <= h.length; i++) {
            bool ok = true;
            for (uint256 j = 0; j < n.length; j++) {
                if (h[i + j] != n[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }

    function startsWith(string memory hay, string memory prefix) internal pure returns (bool) {
        bytes memory h = bytes(hay);
        bytes memory p = bytes(prefix);
        if (p.length > h.length) return false;
        for (uint256 i = 0; i < p.length; i++) {
            if (h[i] != p[i]) return false;
        }
        return true;
    }

    function setUp() public {
        frame = new Chainframe();
        id = frame.mint();
    }

    function rowOf(bytes memory kids, uint8 n) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0x01), uint8(1), n, kids);
    }

    function repeat(bytes memory unit, uint256 n) internal pure returns (bytes memory out) {
        for (uint256 i = 0; i < n; i++) {
            out = bytes.concat(out, unit);
        }
    }

    /// Fills the frame with copies of block b until the contract refuses one; returns how many fit.
    function fill(bytes memory b) internal returns (uint256 count) {
        while (true) {
            (bool ok,) = address(frame).call(abi.encodeCall(Chainframe.append, (id, b)));
            if (!ok) return count;
            count++;
        }
    }

    function test_rows_too_narrow_for_their_children_still_render() public {
        bytes memory button = abi.encodePacked(uint8(0x06), uint8(0), s("Go"));
        frame.append(id, blk("buttons", rowOf(repeat(button, 14), 14)));
        frame.append(id, blk("many", rowOf(repeat(text("x"), 46), 46)));
        bytes memory nested = text("deep");
        for (uint256 i = 0; i < 7; i++) {
            nested = rowOf(bytes.concat(nested, text("x")), 2);
        }
        frame.append(id, blk("nested", nested));
        bytes memory bars = abi.encodePacked(uint8(0x09), s("t"), uint8(1), s("a"), uint32(5));
        bytes memory table = abi.encodePacked(uint8(0x07), uint8(8), uint8(1), repeat(s("c"), 16));
        frame.append(id, blk("narrow", rowOf(repeat(bytes.concat(bars, table), 8), 16)));
        require(contains(frame.svg(id), "deep"), "narrow rows render");
        frame.tokenURI(id);
    }

    function test_strings_must_be_valid_utf8() public {
        frame.append(id, blk("ok", text(unicode"café ✓ 🚀")));
        bytes[6] memory bad = [
            bytes(hex"ff"),
            bytes(hex"c080"),
            bytes(hex"eda080"),
            bytes(hex"efbfbf"),
            bytes(hex"e282"),
            bytes(hex"f4908080")
        ];
        for (uint256 i = 0; i < bad.length; i++) {
            bytes memory b = abi.encodePacked(
                uint8(0xCF), uint8(1), uint8(0), s("u"), uint8(0x03), uint8(0), uint16(bad[i].length), bad[i]
            );
            (bool ok,) = address(frame).call(abi.encodeCall(Chainframe.append, (id, b)));
            require(!ok, "invalid UTF-8 accepted");
        }
        require(frame.blockCount(id) == 1, "only the valid block stored");
    }

    function test_a_frame_has_a_node_budget() public {
        uint256 n = fill(blk("d", rowOf(repeat(hex"0a", 60), 60)));
        require(n * 61 <= frame.MAX_NODES(), "node budget enforced");
        require(n < frame.MAX_BLOCKS(), "budget hit before the block limit");
    }

    /// The worst frames the budgets allow (every block a 1-byte divider, or long wrapped
    /// paragraphs) must still draw in one view call under 50M gas.
    function test_worst_case_frames_render_under_50M_gas() public {
        string memory para =
            "A sentence long enough to wrap onto a second line of the frame, and then some more.";
        bytes memory paras = card("c", repeat(text(para), 12), 12);
        fill(blk("p", paras));
        uint256 before = gasleft();
        frame.tokenURI(id);
        require(before - gasleft() < 50_000_000, "paragraph frame over 50M gas");

        id = frame.mint();
        fill(blk("d", rowOf(repeat(hex"0a", 60), 60)));
        before = gasleft();
        frame.tokenURI(id);
        require(before - gasleft() < 50_000_000, "divider frame over 50M gas");

        id = frame.mint();
        bytes memory word = text("Short label text.");
        fill(blk("t", abi.encodePacked(uint8(0x01), uint8(0), uint8(60), repeat(word, 60))));
        before = gasleft();
        frame.tokenURI(id);
        require(before - gasleft() < 50_000_000, "short-text frame over 50M gas");
    }

    function test_mint_gives_the_caller_frame_1() public view {
        require(id == 1, "first id");
        require(frame.ownerOf(id) == address(this), "owner");
        require(frame.blockCount(id) == 0, "empty");
    }

    function test_empty_frame_renders_a_waiting_svg() public view {
        string memory out = frame.svg(id);
        require(startsWith(out, "<svg"), "svg root");
        require(contains(out, "waiting for blocks"), "waiting text");
    }

    function test_append_renders_text_and_escapes_markup() public {
        frame.append(id, blk("head", card("Release & <notes>", text("a \"quoted\" 'line'"), 1)));
        require(frame.blockCount(id) == 1, "count");
        string memory out = frame.svg(id);
        require(contains(out, "Release &amp; &lt;notes&gt;"), "escaped title");
        require(contains(out, "a &quot;quoted&quot; &apos;line&apos;"), "escaped text");
        require(!contains(out, "<notes>"), "raw markup leaked");
    }

    function test_every_opcode_renders() public {
        bytes memory kids = abi.encodePacked(
            abi.encodePacked(uint8(0x01), uint8(1), uint8(2), text("left"), text("right")), // row stack
            abi.encodePacked(uint8(0x04), uint8(1), s("on track")), // tag
            abi.encodePacked(uint8(0x05), s("Open bugs"), s("3")), // metric
            abi.encodePacked(uint8(0x06), uint8(1), s("Open board")), // button
            abi.encodePacked(uint8(0x07), uint8(2), uint8(1), s("Name"), s("Owner"), s("api"), s("Ana")), // table
            abi.encodePacked(uint8(0x08), s("Tests"), uint8(87)), // progress
            abi.encodePacked(uint8(0x09), s("PRs"), uint8(2), s("Mon"), uint32(4), s("Tue"), uint32(9)), // bars
            abi.encodePacked(uint8(0x0A)), // divider
            abi.encodePacked(uint8(0x0B), s("rsvp"), uint8(1), uint8(0x0C), s("Input"), s("email")), // form
            abi.encodePacked(uint8(0x0D), s("42")) // raw
        );
        frame.append(id, blk("all", card("All", kids, 10)));
        string memory out = frame.svg(id);
        string[13] memory want = [
            "left",
            "right",
            "on track",
            "Open bugs",
            "Open board",
            "Owner",
            "Ana",
            "Tests",
            "87%",
            "Tue",
            "rsvp",
            "email",
            "42"
        ];
        for (uint256 i = 0; i < want.length; i++) {
            require(contains(out, want[i]), want[i]);
        }
    }

    function test_amend_and_removed_blocks_render_a_banner() public {
        frame.append(id, blk("a", text("first")));
        frame.append(id, abi.encodePacked(uint8(0xCF), uint8(1), uint8(1), s("a"), text("second")));
        frame.append(id, abi.encodePacked(uint8(0xCF), uint8(1), uint8(2), s("a")));
        string memory out = frame.svg(id);
        require(contains(out, "AMENDED a"), "amend banner");
        require(contains(out, "REMOVED a"), "removed banner");
        require(contains(out, "second"), "amended content");
    }

    function test_tokenURI_is_base64_json() public {
        frame.append(id, blk("a", text("hello")));
        require(startsWith(frame.tokenURI(id), "data:application/json;base64,"), "data uri");
    }

    function test_only_the_owner_can_append() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(Chainframe.NotOwner.selector);
        frame.append(id, blk("a", text("x")));
    }

    function test_sealed_frames_refuse_blocks() public {
        frame.seal(id);
        vm.expectRevert(Chainframe.Sealed.selector);
        frame.append(id, blk("a", text("x")));
    }

    function test_malformed_blocks_are_refused() public {
        bytes memory good = blk("a", text("x"));
        bytes memory badMagic = bytes.concat(good);
        badMagic[0] = 0x00;
        bytes memory truncated = new bytes(good.length - 1);
        for (uint256 i = 0; i < truncated.length; i++) {
            truncated[i] = good[i];
        }
        bytes memory trailing = bytes.concat(good, hex"00");
        bytes memory control = bytes.concat(good);
        control[control.length - 1] = 0x01;
        bytes memory badOp = blk("a", hex"7e");
        bytes[5] memory bad = [badMagic, truncated, trailing, control, badOp];
        for (uint256 i = 0; i < bad.length; i++) {
            (bool ok,) = address(frame).call(abi.encodeCall(Chainframe.append, (id, bad[i])));
            require(!ok, "malformed block accepted");
        }
        require(frame.blockCount(id) == 0, "nothing stored");
    }

    function test_depth_over_the_limit_is_refused() public {
        bytes memory node = text("x");
        for (uint256 i = 0; i < 8; i++) {
            node = abi.encodePacked(uint8(0x01), uint8(0), uint8(1), node);
        }
        vm.expectRevert(abi.encodeWithSelector(Chainframe.Malformed.selector, uint256(9 + 3 * 8)));
        frame.append(id, blk("deep", node));
    }

    function test_frame_block_limit() public {
        uint256 max = frame.MAX_BLOCKS();
        for (uint256 i = 0; i < max; i++) {
            frame.append(id, blk("a", text("x")));
        }
        vm.expectRevert(Chainframe.FrameFull.selector);
        frame.append(id, blk("a", text("x")));
    }

    /// A frame filled to MAX_BLOCKS with dashboard-sized cards (heading, line, tag, metric,
    /// progress) must render in one view call under 30M gas, the default block gas limit.
    /// Frames of long wrapped paragraphs cost more: see the README's limits.
    function test_a_full_frame_renders_within_a_view_call_budget() public {
        bytes memory kids = abi.encodePacked(
            abi.encodePacked(uint8(0x03), uint8(1), s("Deploy window")),
            text("Freeze starts at 18:00, rollback plan attached."),
            abi.encodePacked(uint8(0x04), uint8(1), s("on track")),
            abi.encodePacked(uint8(0x05), s("Open bugs"), s("3")),
            abi.encodePacked(uint8(0x08), s("Tests"), uint8(87))
        );
        bytes memory b = blk("c", card("Card", kids, 5));
        uint256 max = frame.MAX_BLOCKS();
        for (uint256 i = 0; i < max; i++) {
            frame.append(id, b);
        }
        uint256 before = gasleft();
        frame.tokenURI(id);
        uint256 used = before - gasleft();
        require(used < 30_000_000, "tokenURI over 30M gas");
    }
}
