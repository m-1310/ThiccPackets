package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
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

func TestDriveSession(t *testing.T) {
	input := request{Type: "drive", ID: strings.Repeat("a", 64), Bytes: 90000, URL: "https://drive.usercontent.google.com"}
	if !validDrive(input) {
		t.Fatal("Drive download rejected")
	}
	input.URL = "https://drive.usercontent.google.com.example.test"
	if validDrive(input) {
		t.Fatal("Unexpected download host accepted")
	}

	folder := t.TempDir()
	if err := os.WriteFile(filepath.Join(folder, "command.json"), []byte(`{"ok":true,"action":"pause","serial":"1"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(folder, "done"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	var messages, replies bytes.Buffer
	for _, update := range []request{
		{Type: "progress", State: "in_progress", Received: 40000},
		{Type: "progress", State: "complete", Received: 90000, Ack: "1"},
	} {
		payload, err := json.Marshal(update)
		if err != nil {
			t.Fatal(err)
		}
		if err := binary.Write(&messages, binary.NativeEndian, uint32(len(payload))); err != nil {
			t.Fatal(err)
		}
		messages.Write(payload)
	}
	driveSession(&messages, &replies, folder)
	var length uint32
	if err := binary.Read(&replies, binary.NativeEndian, &length); err != nil {
		t.Fatal(err)
	}
	var reply response
	if err := json.Unmarshal(replies.Next(int(length)), &reply); err != nil || reply.Action != "pause" {
		t.Fatalf("Expected pause command, got %#v %v", reply, err)
	}
	status, err := os.ReadFile(filepath.Join(folder, "status.json"))
	if err != nil || !bytes.Contains(status, []byte(`"state":"complete"`)) {
		t.Fatalf("Expected completion snapshot, got %s %v", status, err)
	}
}
