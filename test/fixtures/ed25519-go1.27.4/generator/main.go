// Command generator records the verdict of Go's crypto/ed25519.Verify for
// every pinned input vector and prints the result as a JSON fixture.
//
// Expected values come from Go only, never from the SDK under test. Run it
// with the pinned toolchain (see ../README.md):
//
//	GOTOOLCHAIN=go1.27.4 go run main.go <ed25519vectors.json> <sign.input.gz> > ../vectors.json
package main

import (
	"bufio"
	"compress/gzip"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strings"
)

const (
	wantGoVersion        = "go1.27.4"
	ed25519VectorsSHA256 = "ed3dd0730ec5ef2dbfd629186fbefeb6299cbbf9a6ed94af0478f07291acacca"
	signInputSHA256      = "ae02ad0b05f2aa54bbc1a90cd87d1733932caa298a243e69d6623f27d1251d5c"
)

type edgeVector struct {
	A, R, S, M string
	Flags      []string
}

type edgeCase struct {
	ID        int      `json:"id"`
	PublicKey string   `json:"publicKey"`
	Signature string   `json:"signature"`
	Message   string   `json:"message"`
	Flags     []string `json:"flags"`
	GoVerify  bool     `json:"goVerify"`
}

type hexCase struct {
	ID         string `json:"id"`
	PublicKey  string `json:"publicKey"`
	Signature  string `json:"signature"`
	MessageHex string `json:"messageHex"`
	GoVerify   bool   `json:"goVerify"`
}

type fixture struct {
	GoVersion      string     `json:"goVersion"`
	Sources        []string   `json:"sources"`
	Ed25519Vectors []edgeCase `json:"ed25519vectors"`
	SignInput      []hexCase  `json:"signInput"`
	Malleability   hexCase    `json:"malleability"`
}

func main() {
	if len(os.Args) != 3 {
		fail("usage: generator <ed25519vectors.json> <sign.input.gz>")
	}
	if runtime.Version() != wantGoVersion {
		fail("toolchain is %s; run with GOTOOLCHAIN=%s", runtime.Version(), wantGoVersion)
	}

	out := fixture{
		GoVersion: runtime.Version(),
		Sources: []string{
			"filippo.io/mostly-harmless/ed25519vectors@v0.0.0-20210322192420-30a2d7243a94 ed25519vectors.json sha256:" + ed25519VectorsSHA256,
			"go1.27.4 (7b2881024c95a11ddb86663a616340aa3a88b67f) src/crypto/ed25519/testdata/sign.input.gz sha256:" + signInputSHA256,
			"go1.27.4 (7b2881024c95a11ddb86663a616340aa3a88b67f) src/crypto/ed25519/ed25519_test.go TestMalleability",
		},
	}

	var edge []edgeVector
	if err := json.Unmarshal(readPinned(os.Args[1], ed25519VectorsSHA256), &edge); err != nil {
		fail("parse ed25519vectors.json: %v", err)
	}
	for i, v := range edge {
		pub, sig := mustHex(v.A), mustHex(v.R+v.S)
		out.Ed25519Vectors = append(out.Ed25519Vectors, edgeCase{
			ID:        i,
			PublicKey: v.A,
			Signature: v.R + v.S,
			Message:   v.M,
			Flags:     v.Flags,
			GoVerify:  ed25519.Verify(pub, []byte(v.M), sig),
		})
	}

	gz, err := gzip.NewReader(strings.NewReader(string(readPinned(os.Args[2], signInputSHA256))))
	if err != nil {
		fail("open sign.input.gz: %v", err)
	}
	scanner := bufio.NewScanner(gz)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for line := 1; scanner.Scan(); line++ {
		// Same layout Go's TestGolden reads: privateKey:publicKey:message:signature||message
		parts := strings.Split(scanner.Text(), ":")
		if len(parts) != 5 {
			fail("sign.input line %d: want 5 fields, got %d", line, len(parts))
		}
		pub, msg := mustHex(parts[1]), mustHex(parts[2])
		sig := mustHex(parts[3])[:ed25519.SignatureSize]
		out.SignInput = append(out.SignInput, hexCase{
			ID:         fmt.Sprintf("sign.input:%d", line),
			PublicKey:  parts[1],
			Signature:  hex.EncodeToString(sig),
			MessageHex: parts[2],
			GoVerify:   ed25519.Verify(pub, msg, sig),
		})
	}
	if err := scanner.Err(); err != nil {
		fail("read sign.input: %v", err)
	}

	// TestMalleability: a valid signature with L added to S.
	malPub := "7d4d0e7f6153a69b6242b522abbee685fda4420f8834b108c3bdae369ef549fa"
	malSig := "7c38e026f29e14aabd059a0f2db8b0cd783040609a8be684db12f82a27774ab0" +
		"67654bce3832c2d76f8f6f5dafc08d9339d4eef676573336a5c51eb6f946b31d"
	malMsg := "54657374"
	out.Malleability = hexCase{
		ID:         "TestMalleability",
		PublicKey:  malPub,
		Signature:  malSig,
		MessageHex: malMsg,
		GoVerify:   ed25519.Verify(mustHex(malPub), mustHex(malMsg), mustHex(malSig)),
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		fail("encode: %v", err)
	}

	accepted := 0
	for _, v := range out.Ed25519Vectors {
		if v.GoVerify {
			accepted++
		}
	}
	fmt.Fprintf(os.Stderr, "ed25519vectors: %d accepted, %d rejected\n", accepted, len(out.Ed25519Vectors)-accepted)
}

func readPinned(path, wantSHA256 string) []byte {
	data, err := os.ReadFile(path)
	if err != nil {
		fail("read %s: %v", path, err)
	}
	if got := fmt.Sprintf("%x", sha256.Sum256(data)); got != wantSHA256 {
		fail("%s: sha256 %s, want %s", path, got, wantSHA256)
	}
	return data
}

func mustHex(s string) []byte {
	b, err := hex.DecodeString(s)
	if err != nil {
		fail("bad hex %q: %v", s, err)
	}
	return b
}

func fail(format string, args ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", args...)
	os.Exit(1)
}
