package main

import (
	"bytes"
	"encoding/binary"
	"path/filepath"
	"testing"
)

func TestNativeOrigin(t *testing.T) {
	allowedOrigin = "chrome-extension://jghlbdcpfohcmadjkckgpghldokieflc/"
	manifest, err := filepath.Abs(manifestName)
	if err != nil {
		t.Fatal(err)
	}
	if !isBrowser([]string{"test", allowedOrigin}) || !isBrowser([]string{"test", manifest, firefoxID}) {
		t.Fatal("registered browser origins should be accepted")
	}
	if isBrowser([]string{"test", "chrome-extension://different/"}) ||
		isBrowser([]string{"test", manifest, "different@example.org"}) ||
		isBrowser([]string{"test", manifestName, firefoxID}) {
		t.Fatal("unexpected browser identity should fail")
	}
}

func TestNativeMessageLength(t *testing.T) {
	var framed bytes.Buffer
	if err := binary.Write(&framed, binary.NativeEndian, uint32(120*1024+1)); err != nil {
		t.Fatal(err)
	}
	if _, err := readRequest(&framed); err == nil {
		t.Fatal("oversized frame accepted")
	}
}
