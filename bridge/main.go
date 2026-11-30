package main

import (
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

var allowedOrigin string

const firefoxID = "thiccpackets@thiccpackets.app"
const manifestName = "app.thiccpackets.desktop.json"

func isBrowser(args []string) bool {
	if len(args) > 1 && allowedOrigin != "" && args[1] == allowedOrigin {
		return true
	}
	return len(args) > 2 && args[2] == firefoxID && filepath.IsAbs(args[1]) && filepath.Base(args[1]) == manifestName
}

type request struct {
	Type  string   `json:"type"`
	URL   string   `json:"url"`
	URLs  []string `json:"urls"`
	Name  string   `json:"name"`
	MIME  string   `json:"mime"`
	Bytes int64    `json:"bytes"`
	Later bool     `json:"later"`
}

type response struct {
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
	Count int    `json:"count,omitempty"`
}

func readRequest(input io.Reader) (request, error) {
	var length uint32
	if err := binary.Read(input, binary.NativeEndian, &length); err != nil {
		return request{}, err
	}
	if length == 0 || length > 120*1024 {
		return request{}, errors.New("invalid message length")
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(input, payload); err != nil {
		return request{}, err
	}
	var message request
	err := json.Unmarshal(payload, &message)
	return message, err
}

func writeResponse(output io.Writer, reply response) {
	payload, err := json.Marshal(reply)
	if err != nil {
		return
	}
	if binary.Write(output, binary.NativeEndian, uint32(len(payload))) == nil {
		_, _ = output.Write(payload)
	}
}

func desktopPath(hostPath string) string {
	root := filepath.Dir(filepath.Dir(filepath.Dir(hostPath)))
	if runtime.GOOS == "windows" {
		return filepath.Join(root, "ThiccPackets.exe")
	}
	return filepath.Join(root, "MacOS", "ThiccPackets")
}

func validURL(rawURL string) bool {
	link, err := url.Parse(rawURL)
	return err == nil && len(rawURL) <= 8000 && link.Hostname() != "" && link.User == nil &&
		(link.Scheme == "http" || link.Scheme == "https")
}

func launch(message request) response {
	// Old extension builds submit a single URL.
	if message.Type == "" {
		message.Type = "queue"
		message.URLs = []string{message.URL}
	}
	switch message.Type {
	case "queue":
		if len(message.URLs) == 0 || len(message.URLs) > 200 {
			return response{Error: "Choose 1 to 200 download links."}
		}
		for _, link := range message.URLs {
			if !validURL(link) {
				return response{Error: "Use HTTP or HTTPS links without embedded credentials."}
			}
		}
	case "capture":
		if !validURL(message.URL) || message.Bytes < 1024*1024 || len(message.Name) > 500 || len(message.MIME) > 200 {
			return response{Error: "Chrome kept this download."}
		}
	case "ping":
	default:
		return response{Error: "Unsupported Chrome request."}
	}
	location, err := os.Executable()
	if err != nil {
		return response{Error: "Could not locate the ThiccPackets installation."}
	}
	folder, err := os.MkdirTemp("", "thiccpackets-bridge-")
	if err != nil {
		return response{Error: "Could not create the browser request."}
	}
	defer os.RemoveAll(folder)
	deadline := time.Now().Add(12 * time.Second)
	payload, err := json.Marshal(struct {
		Deadline int64   `json:"deadline"`
		Request  request `json:"request"`
	}{deadline.UnixMilli(), message})
	if err != nil || os.WriteFile(filepath.Join(folder, "request.json"), payload, 0600) != nil {
		return response{Error: "Could not save the browser request."}
	}
	argument := "--thiccpackets-request=" + base64.RawURLEncoding.EncodeToString([]byte(folder))
	command := exec.Command(desktopPath(location), argument)
	for _, item := range os.Environ() {
		name, _, _ := strings.Cut(item, "=")
		switch strings.ToUpper(name) {
		case "ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH":
			continue
		}
		command.Env = append(command.Env, item)
	}
	if err := command.Start(); err != nil {
		return response{Error: "Could not open the ThiccPackets desktop app."}
	}
	_ = command.Process.Release()
	for time.Now().Before(deadline) {
		if payload, err := os.ReadFile(filepath.Join(folder, "reply.json")); err == nil {
			var reply response
			if len(payload) > 4096 || json.Unmarshal(payload, &reply) != nil {
				return response{Error: "The desktop app returned an invalid reply."}
			}
			return reply
		}
		time.Sleep(40 * time.Millisecond)
	}
	return response{Error: "The desktop app did not respond. Install or reconnect ThiccPackets."}
}

func main() {
	if !isBrowser(os.Args) {
		writeResponse(os.Stdout, response{Error: "This browser extension is not authorized."})
		return
	}
	message, err := readRequest(os.Stdin)
	if err != nil {
		writeResponse(os.Stdout, response{Error: "Invalid message from Chrome."})
		return
	}
	writeResponse(os.Stdout, launch(message))
}
