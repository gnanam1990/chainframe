// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title Chainframe: OpenUI Lang, drawn by a contract
/// @notice Each frame holds blocks of cf/1 bytes. The host parses and evaluates OpenUI Lang with
/// lang-core and compiles each finished block (see src/bytecode.ts). This contract checks every
/// block on append and draws the whole frame as SVG in `svg` and `tokenURI`, with no off-chain
/// renderer. It never parses OpenUI Lang, runs actions or moves value.
/// @dev Not an ERC-721: frames have an owner and a tokenURI, but no transfers or approvals.
contract Chainframe {
    // ── Limits (keep in step with LIMITS in src/bytecode.ts) ──
    uint256 public constant MAX_BLOCKS = 64;
    uint256 public constant MAX_BLOCK_BYTES = 8192;
    /// Render budgets per frame, so the worst frame the contract accepts still draws in one view call.
    uint256 public constant MAX_NODES = 1024;
    uint256 public constant MAX_FRAME_BYTES = 24576;
    uint256 internal constant MAX_STRING = 512;
    uint256 internal constant MAX_DEPTH = 8;
    uint256 internal constant MAX_CHILDREN = 64;
    uint256 internal constant MAX_COLUMNS = 8;
    uint256 internal constant MAX_ROWS = 32;
    uint256 internal constant MAX_BARS = 16;

    // ── Opcodes ──
    uint256 internal constant STACK = 0x01;
    uint256 internal constant CARD = 0x02;
    uint256 internal constant TEXT = 0x03;
    uint256 internal constant TAG = 0x04;
    uint256 internal constant METRIC = 0x05;
    uint256 internal constant BUTTON = 0x06;
    uint256 internal constant TABLE = 0x07;
    uint256 internal constant PROGRESS = 0x08;
    uint256 internal constant BARS = 0x09;
    uint256 internal constant DIVIDER = 0x0A;
    uint256 internal constant FORM = 0x0B;
    uint256 internal constant HOSTONLY = 0x0C;
    uint256 internal constant RAW = 0x0D;

    // ── Layout ──
    uint256 internal constant WIDTH = 480;
    uint256 internal constant PAD = 16;
    uint256 internal constant GAP = 10;
    /// Narrowest width any node is drawn at; rows too narrow for their children stack instead.
    uint256 internal constant MIN_W = 100;

    struct Frame {
        address owner;
        bool closed;
        uint32 nodes;
        uint32 size;
        bytes[] blocks;
    }

    mapping(uint256 => Frame) internal frames;
    uint256 public totalFrames;

    error NoFrame();
    error NotOwner();
    error Sealed();
    error FrameFull();
    error Malformed(uint256 at);

    event Minted(uint256 indexed id, address indexed owner);
    event Appended(uint256 indexed id, uint256 index, uint256 size);
    event FrameSealed(uint256 indexed id);

    // ───────────────────────────── Writes ─────────────────────────────

    /// @notice A new, empty frame owned by the caller.
    function mint() external returns (uint256 id) {
        id = ++totalFrames;
        frames[id].owner = msg.sender;
        emit Minted(id, msg.sender);
    }

    /// @notice Add one cf/1 block to the end of a frame. Refuses anything malformed.
    function append(uint256 id, bytes calldata blockBytes) external {
        Frame storage f = _owned(id);
        if (f.closed) revert Sealed();
        if (f.blocks.length >= MAX_BLOCKS) revert FrameFull();
        if (blockBytes.length > MAX_BLOCK_BYTES) revert Malformed(MAX_BLOCK_BYTES);
        uint256 nodes = f.nodes + _checkBlock(blockBytes);
        uint256 size = f.size + blockBytes.length;
        if (nodes > MAX_NODES || size > MAX_FRAME_BYTES) revert FrameFull();
        f.nodes = uint32(nodes);
        f.size = uint32(size);
        f.blocks.push(blockBytes);
        emit Appended(id, f.blocks.length - 1, blockBytes.length);
    }

    /// @notice No more blocks: the stream ended.
    function seal(uint256 id) external {
        Frame storage f = _owned(id);
        f.closed = true;
        emit FrameSealed(id);
    }

    function _owned(uint256 id) internal view returns (Frame storage f) {
        f = frames[id];
        if (f.owner == address(0)) revert NoFrame();
        if (f.owner != msg.sender) revert NotOwner();
    }

    // ───────────────────────────── Reads ─────────────────────────────

    function ownerOf(uint256 id) external view returns (address) {
        return _frame(id).owner;
    }

    function blockCount(uint256 id) external view returns (uint256) {
        return _frame(id).blocks.length;
    }

    function isSealed(uint256 id) external view returns (bool) {
        return _frame(id).closed;
    }

    function blockAt(uint256 id, uint256 index) external view returns (bytes memory) {
        return _frame(id).blocks[index];
    }

    function _frame(uint256 id) internal view returns (Frame storage f) {
        f = frames[id];
        if (f.owner == address(0)) revert NoFrame();
    }

    /// @notice ERC-721 metadata shape: JSON with the SVG as its image, both base64 data URIs.
    function tokenURI(uint256 id) external view returns (string memory) {
        bytes memory image = bytes(_svg(id));
        bytes memory json = abi.encodePacked(
            '{"name":"Chainframe #',
            _utoa(id),
            '","description":"An OpenUI Lang program, compiled off-chain and drawn by this contract.","image":"data:image/svg+xml;base64,',
            _base64(image),
            '"}'
        );
        return string(abi.encodePacked("data:application/json;base64,", _base64(json)));
    }

    /// @notice The frame as an SVG document.
    function svg(uint256 id) external view returns (string memory) {
        return _svg(id);
    }

    // ─────────────────────── Validation (calldata) ───────────────────────

    /// Returns the block's node count.
    function _checkBlock(bytes calldata b) internal pure returns (uint256) {
        if (b.length < 3 || uint8(b[0]) != 0xCF) revert Malformed(0);
        if (uint8(b[1]) != 1) revert Malformed(1);
        uint256 kind = uint8(b[2]);
        if (kind > 2) revert Malformed(2);
        uint256[1] memory count;
        uint256 i = _checkStr(b, 3);
        if (kind != 2) i = _checkNode(b, i, 1, count);
        if (i != b.length) revert Malformed(i);
        return count[0];
    }

    function _u8c(bytes calldata b, uint256 i) internal pure returns (uint256) {
        if (i >= b.length) revert Malformed(i);
        return uint8(b[i]);
    }

    function _checkStr(bytes calldata b, uint256 i) internal pure returns (uint256) {
        uint256 len = (_u8c(b, i) << 8) | _u8c(b, i + 1);
        uint256 start = i + 2;
        uint256 end = start + len;
        if (len > MAX_STRING || end > b.length) revert Malformed(i);
        for (uint256 k = start; k < end;) {
            k = _checkChar(b, k, end);
        }
        return end;
    }

    /// One strict UTF-8 character with no control characters (C0 or DEL), surrogates,
    /// overlong forms or U+FFFE/U+FFFF, so the SVG is always well-formed XML.
    function _checkChar(bytes calldata b, uint256 k, uint256 end) internal pure returns (uint256) {
        uint256 c = uint8(b[k]);
        if (c < 0x80) {
            if (c < 0x20 || c == 0x7F) revert Malformed(k);
            return k + 1;
        }
        uint256 extra = 3;
        uint256 lo = 0x80;
        uint256 hi = 0xBF;
        if (c >= 0xC2 && c <= 0xDF) extra = 1;
        else if (c >= 0xE0 && c <= 0xEF) extra = 2;
        else if (c < 0xF0 || c > 0xF4) revert Malformed(k);
        if (c == 0xE0) lo = 0xA0;
        if (c == 0xED) hi = 0x9F;
        if (c == 0xF0) lo = 0x90;
        if (c == 0xF4) hi = 0x8F;
        if (k + extra >= end) revert Malformed(k);
        for (uint256 j = 1; j <= extra; j++) {
            uint256 d = uint8(b[k + j]);
            if (d < (j == 1 ? lo : 0x80) || d > (j == 1 ? hi : 0xBF)) revert Malformed(k + j);
        }
        if (c == 0xEF && uint8(b[k + 1]) == 0xBF && uint8(b[k + 2]) >= 0xBE) revert Malformed(k);
        return k + extra + 1;
    }

    function _checkKids(bytes calldata b, uint256 i, uint256 depth, uint256[1] memory count)
        internal
        pure
        returns (uint256)
    {
        uint256 n = _u8c(b, i);
        if (n > MAX_CHILDREN) revert Malformed(i);
        i += 1;
        for (uint256 k = 0; k < n; k++) {
            i = _checkNode(b, i, depth + 1, count);
        }
        return i;
    }

    function _checkNode(bytes calldata b, uint256 i, uint256 depth, uint256[1] memory count)
        internal
        pure
        returns (uint256)
    {
        if (depth > MAX_DEPTH) revert Malformed(i);
        count[0] += 1;
        uint256 start = i;
        uint256 op = _u8c(b, i);
        i += 1;
        if (op == STACK) {
            _u8c(b, i);
            return _checkKids(b, i + 1, depth, count);
        }
        if (op == CARD || op == FORM) return _checkKids(b, _checkStr(b, i), depth, count);
        if (op == TEXT || op == BUTTON) {
            _u8c(b, i);
            return _checkStr(b, i + 1);
        }
        if (op == TAG) {
            if (_u8c(b, i) > 2) revert Malformed(i);
            return _checkStr(b, i + 1);
        }
        if (op == METRIC || op == HOSTONLY) return _checkStr(b, _checkStr(b, i));
        if (op == TABLE) {
            uint256 cells = _u8c(b, i);
            uint256 rows = _u8c(b, i + 1);
            if (cells > MAX_COLUMNS || rows > MAX_ROWS) revert Malformed(start);
            cells = cells * (rows + 1);
            i += 2;
            for (uint256 k = 0; k < cells; k++) {
                i = _checkStr(b, i);
            }
            return i;
        }
        if (op == PROGRESS) {
            i = _checkStr(b, i);
            if (_u8c(b, i) > 100) revert Malformed(i);
            return i + 1;
        }
        if (op == BARS) {
            i = _checkStr(b, i);
            uint256 n = _u8c(b, i);
            if (n > MAX_BARS) revert Malformed(i);
            i += 1;
            for (uint256 k = 0; k < n; k++) {
                i = _checkStr(b, i) + 4;
                if (i > b.length) revert Malformed(i - 4);
            }
            return i;
        }
        if (op == DIVIDER) return i;
        if (op == RAW) return _checkStr(b, i);
        revert Malformed(start);
    }

    // ───────────────────────────── Rendering ─────────────────────────────
    // Blocks were checked on append, so the reads below skip bounds checks.

    /// A growable output buffer: `data` has spare capacity past `len`.
    struct Out {
        bytes data;
        uint256 len;
    }

    function _svg(uint256 id) internal view returns (string memory) {
        Frame storage f = _frame(id);
        Out memory o = Out(new bytes(4096), 0);
        uint256 y = PAD;
        uint256 n = f.blocks.length;
        if (n == 0) {
            y = _line(o, PAD, y, "s", bytes("waiting for blocks..."));
        }
        for (uint256 k = 0; k < n; k++) {
            bytes memory b = f.blocks[k];
            uint256 kind = _rb(b, 2);
            uint256 i = 5 + _ru16(b, 3);
            if (kind != 0) {
                y = _banner(o, b, kind, y);
            }
            if (kind != 2) {
                (, y) = _node(o, b, i, PAD, y, WIDTH - 2 * PAD);
            }
        }
        uint256 height = y + 30;
        Out memory doc = Out(new bytes(o.len + 1024), 0);
        _put(
            doc,
            abi.encodePacked(
                '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="',
                _utoa(height),
                '" viewBox="0 0 480 ',
                _utoa(height),
                '"><style>text{font-family:ui-monospace,Menlo,Consolas,monospace;fill:#1d1d21}',
                ".t{font-size:12px}.h{font-size:18px;font-weight:700}.b{font-size:13px;font-weight:700}",
                ".s{font-size:11px;fill:#6b6b76}.w{font-size:12px;fill:#fff}.c{fill:none;stroke:#cfccc4}",
                ".d{fill:none;stroke:#8a8794;stroke-dasharray:4 3}</style>",
                '<rect width="100%" height="100%" fill="#fbfaf7"/>'
            )
        );
        _putRange(doc, o.data, 0, o.len);
        _put(
            doc,
            abi.encodePacked(
                '<text class="s" x="16" y="',
                _utoa(height - 12),
                '">chainframe #',
                _utoa(id),
                " | ",
                _utoa(n),
                n == 1 ? " block | " : " blocks | ",
                f.closed ? "sealed" : "streaming",
                " | drawn on-chain</text></svg>"
            )
        );
        return string(_done(doc));
    }

    function _banner(Out memory o, bytes memory b, uint256 kind, uint256 y) internal pure returns (uint256) {
        _put(
            o,
            abi.encodePacked(
                '<rect x="16" y="',
                _utoa(y),
                '" width="448" height="22" rx="4" fill="#b3261e"/><text class="w" x="24" y="'
            )
        );
        _put(o, abi.encodePacked(_utoa(y + 15), '">', kind == 1 ? "AMENDED " : "REMOVED "));
        _esc(o, b, 5, _ru16(b, 3), 48);
        _put(o, bytes(kind == 1 ? " - replaces the block above</text>" : " - ignore the block above</text>"));
        return y + 22 + GAP;
    }

    /// Draw the node at b[i] in the box (x, y, w). Returns the index after it and the next y.
    function _node(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        if (w < MIN_W) w = MIN_W;
        uint256 op = _rb(b, i);
        i += 1;
        if (op == STACK) return _stack(o, b, i, x, y, w);
        if (op == CARD || op == FORM) return _card(o, b, i, x, y, w, op == FORM);
        if (op == TEXT) return _text(o, b, i + 1, x, y, w, _rb(b, i) == 1);
        if (op == RAW) return _text(o, b, i, x, y, w, false);
        if (op == TAG) return _tag(o, b, i, x, y, w);
        if (op == METRIC) return _metric(o, b, i, x, y, w);
        if (op == BUTTON) return _button(o, b, i, x, y, w);
        if (op == TABLE) return _table(o, b, i, x, y, w);
        if (op == PROGRESS) return _progress(o, b, i, x, y, w);
        if (op == BARS) return _bars(o, b, i, x, y, w);
        if (op == HOSTONLY) return _hostonly(o, b, i, x, y, w);
        // DIVIDER
        _put(
            o,
            abi.encodePacked(
                '<line x1="', _utoa(x), '" x2="', _utoa(x + w), '" y1="', _utoa(y + 4), '" y2="', _utoa(y + 4)
            )
        );
        _put(o, bytes('" stroke="#cfccc4"/>'));
        return (i, y + 8 + GAP);
    }

    function _stack(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        bool row = _rb(b, i) == 1;
        uint256 n = _rb(b, i + 1);
        i += 2;
        if (!row || n < 2 || w < n * MIN_W + (n - 1) * GAP) {
            for (uint256 k = 0; k < n; k++) {
                (i, y) = _node(o, b, i, x, y, w);
            }
            return (i, y);
        }
        uint256 cw = (w - (n - 1) * GAP) / n;
        uint256 bottom = y;
        for (uint256 k = 0; k < n; k++) {
            uint256 yk;
            (i, yk) = _node(o, b, i, x + k * (cw + GAP), y, cw);
            if (yk > bottom) bottom = yk;
        }
        return (i, bottom);
    }

    function _card(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w, bool form)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 top = y;
        uint256 len = _ru16(b, i);
        _put(o, abi.encodePacked('<text class="b" x="', _utoa(x + 12), '" y="', _utoa(y + 22), '">'));
        if (form) _put(o, bytes("form "));
        _esc(o, b, i + 2, len, _chars(w - 24, 78));
        if (form) _put(o, bytes(" (fill in on the host)"));
        _put(o, bytes("</text>"));
        i += 2 + len;
        uint256 n = _rb(b, i);
        i += 1;
        y += 34;
        for (uint256 k = 0; k < n; k++) {
            (i, y) = _node(o, b, i, x + 12, y, w - 24);
        }
        y += 2;
        _put(
            o,
            abi.encodePacked(
                '<rect class="',
                form ? "d" : "c",
                '" x="',
                _utoa(x),
                '" y="',
                _utoa(top),
                '" width="',
                _utoa(w)
            )
        );
        _put(o, abi.encodePacked('" height="', _utoa(y - top), '" rx="8"/>'));
        return (i, y + GAP);
    }

    /// Word-wrapped text: one <text> per line, split at spaces within the line's character budget.
    function _text(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w, bool heading)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 len = _ru16(b, i);
        uint256 p = i + 2;
        uint256 end = p + len;
        uint256 max = heading ? _chars(w, 108) : _chars(w, 72);
        uint256 lh = heading ? 24 : 17;
        while (p < end) {
            uint256 cut = end;
            uint256 next = end;
            if (end - p > max) {
                cut = p + max;
                while (cut > p && _rb(b, cut) != 0x20) cut--;
                if (cut == p) {
                    cut = p + max;
                    while (cut > p + 1 && (_rb(b, cut) & 0xC0) == 0x80) cut--;
                    next = cut;
                } else {
                    next = cut + 1;
                }
            }
            y += lh;
            _put(
                o,
                abi.encodePacked(
                    '<text class="',
                    heading ? "h" : "t",
                    '" x="',
                    _utoa(x),
                    '" y="',
                    _utoa(y - (heading ? 6 : 4)),
                    '">'
                )
            );
            _esc(o, b, p, cut - p, max);
            _put(o, bytes("</text>"));
            p = next;
        }
        return (end, y + 4);
    }

    function _tag(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 color = _rb(b, i);
        uint256 len = _ru16(b, i + 1);
        uint256 shown = len < _chars(w - 16, 66) ? len : _chars(w - 16, 66);
        uint256 pw = shown * 66 / 10 + 18;
        _put(
            o,
            abi.encodePacked(
                '<rect x="',
                _utoa(x),
                '" y="',
                _utoa(y),
                '" width="',
                _utoa(pw),
                '" height="20" rx="10" fill="',
                color == 1 ? "#d7f0dc" : color == 2 ? "#f8d7d3" : "#e7e5df"
            )
        );
        _put(o, abi.encodePacked('"/><text class="s" x="', _utoa(x + 9), '" y="', _utoa(y + 14), '">'));
        _esc(o, b, i + 3, len, shown);
        _put(o, bytes("</text>"));
        return (i + 3 + len, y + 20 + GAP);
    }

    function _metric(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 len = _ru16(b, i);
        _put(o, abi.encodePacked('<text class="s" x="', _utoa(x), '" y="', _utoa(y + 12), '">'));
        _esc(o, b, i + 2, len, _chars(w, 66));
        i += 2 + len;
        len = _ru16(b, i);
        _put(o, abi.encodePacked('</text><text class="h" x="', _utoa(x), '" y="', _utoa(y + 34), '">'));
        _esc(o, b, i + 2, len, _chars(w, 108));
        _put(o, bytes("</text>"));
        return (i + 2 + len, y + 40 + GAP);
    }

    function _button(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        bool primary = _rb(b, i) == 1;
        uint256 len = _ru16(b, i + 1);
        uint256 shown = len < _chars(w - 24, 72) ? len : _chars(w - 24, 72);
        _put(
            o,
            abi.encodePacked(
                '<rect x="',
                _utoa(x),
                '" y="',
                _utoa(y),
                '" width="',
                _utoa(shown * 72 / 10 + 24),
                '" height="28" rx="6" ',
                primary ? 'fill="#2f3fd8"' : 'class="c"',
                '/><text class="'
            )
        );
        _put(o, abi.encodePacked(primary ? "w" : "t", '" x="', _utoa(x + 12), '" y="', _utoa(y + 18), '">'));
        _esc(o, b, i + 3, len, shown);
        _put(o, bytes("</text>"));
        return (i + 3 + len, y + 28 + GAP);
    }

    function _table(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 nc = _rb(b, i);
        uint256 nr = _rb(b, i + 1);
        i += 2;
        if (nc == 0) return (i, y);
        uint256 cw = w / nc;
        uint256 max = _chars(cw - 6, 72);
        for (uint256 r = 0; r <= nr; r++) {
            y += 18;
            for (uint256 c = 0; c < nc; c++) {
                uint256 len = _ru16(b, i);
                _put(
                    o,
                    abi.encodePacked(
                        '<text class="',
                        r == 0 ? "b" : "t",
                        '" x="',
                        _utoa(x + c * cw),
                        '" y="',
                        _utoa(y - 5),
                        '">'
                    )
                );
                _esc(o, b, i + 2, len, max);
                _put(o, bytes("</text>"));
                i += 2 + len;
            }
            if (r == 0) {
                _put(
                    o,
                    abi.encodePacked(
                        '<line x1="', _utoa(x), '" x2="', _utoa(x + w), '" y1="', _utoa(y), '" y2="', _utoa(y)
                    )
                );
                _put(o, bytes('" stroke="#cfccc4"/>'));
            }
        }
        return (i, y + GAP);
    }

    function _progress(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 len = _ru16(b, i);
        uint256 pct = _rb(b, i + 2 + len);
        _put(o, abi.encodePacked('<text class="t" x="', _utoa(x), '" y="', _utoa(y + 12), '">'));
        _esc(o, b, i + 2, len, _chars(w, 72) - 5);
        _put(
            o,
            abi.encodePacked(
                " ",
                _utoa(pct),
                '%</text><rect x="',
                _utoa(x),
                '" y="',
                _utoa(y + 18),
                '" width="',
                _utoa(w),
                '" height="8" rx="4" fill="#e7e5df"/>'
            )
        );
        _put(
            o,
            abi.encodePacked(
                '<rect x="',
                _utoa(x),
                '" y="',
                _utoa(y + 18),
                '" width="',
                _utoa(w * pct / 100),
                '" height="8" rx="4" fill="#2f3fd8"/>'
            )
        );
        return (i + 3 + len, y + 26 + GAP);
    }

    function _bars(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 len = _ru16(b, i);
        _put(o, abi.encodePacked('<text class="b" x="', _utoa(x), '" y="', _utoa(y + 14), '">'));
        _esc(o, b, i + 2, len, _chars(w, 78));
        _put(o, bytes("</text>"));
        i += 2 + len;
        uint256 n = _rb(b, i);
        i += 1;
        // First pass: the largest value sets the scale.
        uint256 top = 1;
        uint256 j = i;
        for (uint256 k = 0; k < n; k++) {
            j += 2 + _ru16(b, j);
            uint256 v = _ru32(b, j);
            if (v > top) top = v;
            j += 4;
        }
        uint256 labelW = w * 3 / 10;
        uint256 barW = w - labelW - 60;
        y += 20;
        for (uint256 k = 0; k < n; k++) {
            len = _ru16(b, i);
            _put(o, abi.encodePacked('<text class="s" x="', _utoa(x), '" y="', _utoa(y + 13), '">'));
            _esc(o, b, i + 2, len, _chars(labelW - 4, 66));
            i += 2 + len;
            uint256 v = _ru32(b, i);
            i += 4;
            _put(
                o,
                abi.encodePacked(
                    '</text><rect x="',
                    _utoa(x + labelW),
                    '" y="',
                    _utoa(y + 3),
                    '" width="',
                    _utoa(barW * v / top),
                    '" height="12" rx="2" fill="#2f3fd8"/>'
                )
            );
            _put(
                o,
                abi.encodePacked(
                    '<text class="s" x="',
                    _utoa(x + labelW + barW * v / top + 6),
                    '" y="',
                    _utoa(y + 13),
                    '">'
                )
            );
            _put(o, abi.encodePacked(_utoa(v), "</text>"));
            y += 18;
        }
        return (i, y + GAP);
    }

    function _hostonly(Out memory o, bytes memory b, uint256 i, uint256 x, uint256 y, uint256 w)
        internal
        pure
        returns (uint256, uint256)
    {
        uint256 len = _ru16(b, i);
        _put(
            o,
            abi.encodePacked(
                '<rect class="d" x="',
                _utoa(x),
                '" y="',
                _utoa(y),
                '" width="',
                _utoa(w),
                '" height="26" rx="4"/><text class="s" x="',
                _utoa(x + 8),
                '" y="',
                _utoa(y + 17),
                '">'
            )
        );
        uint256 max = _chars(w - 16, 66);
        _esc(o, b, i + 2, len, max / 3);
        _put(o, bytes(": "));
        i += 2 + len;
        len = _ru16(b, i);
        _esc(o, b, i + 2, len, max / 2);
        _put(o, bytes(" (host only)</text>"));
        return (i + 2 + len, y + 26 + GAP);
    }

    // ───────────────────────────── Helpers ─────────────────────────────

    /// Characters of a monospace font that fit in `w` px, for a glyph `tenths`/10 px wide.
    function _chars(uint256 w, uint256 tenths) internal pure returns (uint256) {
        uint256 n = w * 10 / tenths;
        return n < 8 ? 8 : n;
    }

    function _line(Out memory o, uint256 x, uint256 y, string memory cls, bytes memory s)
        internal
        pure
        returns (uint256)
    {
        _put(
            o,
            abi.encodePacked(
                '<text class="', cls, '" x="', _utoa(x), '" y="', _utoa(y + 12), '">', s, "</text>"
            )
        );
        return y + 18;
    }

    function _rb(bytes memory b, uint256 i) internal pure returns (uint256 v) {
        assembly {
            v := byte(0, mload(add(add(b, 32), i)))
        }
    }

    function _ru16(bytes memory b, uint256 i) internal pure returns (uint256) {
        return (_rb(b, i) << 8) | _rb(b, i + 1);
    }

    function _ru32(bytes memory b, uint256 i) internal pure returns (uint256) {
        return (_ru16(b, i) << 16) | _ru16(b, i + 2);
    }

    /// Make room for `need` more bytes, doubling the capacity.
    function _grow(Out memory o, uint256 need) internal pure {
        uint256 cap = o.data.length;
        if (o.len + need <= cap) return;
        uint256 next = cap * 2;
        if (next < o.len + need) next = o.len + need + 1024;
        bytes memory fresh = new bytes(next);
        bytes memory old = o.data;
        uint256 len = o.len;
        assembly {
            mcopy(add(fresh, 32), add(old, 32), len)
        }
        o.data = fresh;
    }

    function _put(Out memory o, bytes memory s) internal pure {
        _putRange(o, s, 0, s.length);
    }

    function _putRange(Out memory o, bytes memory s, uint256 from, uint256 len) internal pure {
        _grow(o, len);
        bytes memory d = o.data;
        uint256 at = o.len;
        assembly {
            mcopy(add(add(d, 32), at), add(add(s, 32), from), len)
        }
        o.len = at + len;
    }

    /// Copy b[from..from+len) as SVG text, escaping markup, cut to `max` bytes with "...".
    function _esc(Out memory o, bytes memory b, uint256 from, uint256 len, uint256 max) internal pure {
        bool cut = len > max;
        if (cut) {
            len = max > 3 ? max - 3 : max;
            while (len > 0 && (_rb(b, from + len) & 0xC0) == 0x80) len--;
        }
        uint256 end = from + len;
        uint256 run = from;
        for (uint256 k = from; k < end; k++) {
            uint256 c = _nextMarkup(b, k, end);
            if (c == 0) break;
            k = c - 1;
            c = _rb(b, k);
            _putRange(o, b, run, k - run);
            _put(
                o,
                bytes(
                    c == 0x26
                        ? "&amp;"
                        : c == 0x3C ? "&lt;" : c == 0x3E ? "&gt;" : c == 0x22 ? "&quot;" : "&apos;"
                )
            );
            run = k + 1;
        }
        _putRange(o, b, run, end - run);
        if (cut) _put(o, bytes("..."));
    }

    /// 1 + the index of the first of & < > " ' in b[k..end), or 0 when there is none.
    function _nextMarkup(bytes memory b, uint256 k, uint256 end) internal pure returns (uint256 r) {
        assembly {
            // Bit c is set for c in {0x22 ", 0x26 &, 0x27 ', 0x3C <, 0x3E >}.
            let mask := or(or(or(shl(0x22, 1), shl(0x26, 1)), or(shl(0x27, 1), shl(0x3C, 1))), shl(0x3E, 1))
            let base := add(b, 32)
            let e := add(base, end)
            for { let p := add(base, k) } lt(p, e) { p := add(p, 1) } {
                let c := byte(0, mload(p))
                if and(lt(c, 64), and(shr(c, mask), 1)) {
                    r := add(sub(p, base), 1)
                    break
                }
            }
        }
    }

    function _done(Out memory o) internal pure returns (bytes memory out) {
        out = o.data;
        uint256 len = o.len;
        assembly {
            mstore(out, len)
        }
    }

    function _utoa(uint256 v) internal pure returns (bytes memory s) {
        if (v == 0) return "0";
        uint256 digits;
        for (uint256 t = v; t != 0; t /= 10) {
            digits++;
        }
        s = new bytes(digits);
        while (v != 0) {
            s[--digits] = bytes1(uint8(48 + v % 10));
            v /= 10;
        }
    }

    /// Base64 (RFC 4648, with padding). Same table-lookup approach as OpenZeppelin's Base64 (MIT).
    function _base64(bytes memory data) internal pure returns (bytes memory result) {
        if (data.length == 0) return "";
        string memory table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        result = new bytes(4 * ((data.length + 2) / 3));
        assembly {
            let tablePtr := add(table, 1)
            let resultPtr := add(result, 32)
            let dataPtr := data
            let endPtr := add(data, mload(data))
            // Zero the word after the data so reads past the end see zero bytes.
            let afterPtr := add(endPtr, 32)
            let afterCache := mload(afterPtr)
            mstore(afterPtr, 0x00)
            for {} lt(dataPtr, endPtr) {} {
                dataPtr := add(dataPtr, 3)
                let input := mload(dataPtr)
                mstore8(resultPtr, mload(add(tablePtr, and(shr(18, input), 0x3F))))
                resultPtr := add(resultPtr, 1)
                mstore8(resultPtr, mload(add(tablePtr, and(shr(12, input), 0x3F))))
                resultPtr := add(resultPtr, 1)
                mstore8(resultPtr, mload(add(tablePtr, and(shr(6, input), 0x3F))))
                resultPtr := add(resultPtr, 1)
                mstore8(resultPtr, mload(add(tablePtr, and(input, 0x3F))))
                resultPtr := add(resultPtr, 1)
            }
            mstore(afterPtr, afterCache)
            switch mod(mload(data), 3)
            case 1 {
                mstore8(sub(resultPtr, 1), 0x3d)
                mstore8(sub(resultPtr, 2), 0x3d)
            }
            case 2 { mstore8(sub(resultPtr, 1), 0x3d) }
        }
    }
}
