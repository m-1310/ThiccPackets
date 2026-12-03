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
	Type      string   `json:"type"`
	ID        string   `json:"id,omitempty"`
	URL       string   `json:"url"`
	URLs      []string `json:"urls"`
	Name      string   `json:"name"`
	MIME      string   `json:"mime"`
	Bytes     int64    `json:"bytes"`
	Later     bool     `json:"later"`
	File      string   `json:"file,omitempty"`
	State     string   `json:"state,omitempty"`
	Received  int64    `json:"received"`
	CanResume bool     `json:"canResume"`
	Paused    bool     `json:"paused"`
	Ack       string   `json:"ack,omitempty"`
	Failed    bool     `json:"failed,omitempty"`
}

type response struct {
	OK     bool   `json:"ok"`
	Error  string `json:"error,omitempty"`
	Count  int    `json:"count,omitempty"`
	Action string `json:"action,omitempty"`
	Serial string `json:"serial,omitempty"`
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

func launch(message request, serve func(string, response)) response {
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
	case "capture", "drive":
		if !validURL(message.URL) || message.Bytes < 64*1024 || len(message.Name) > 500 || len(message.MIME) > 200 {
			return response{Error: "Chrome kept this download."}
		}
		if message.Type == "drive" && !validDrive(message) {
			return response{Error: "Invalid Google Drive download."}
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
			if serve != nil && reply.OK {
				serve(folder, reply)
			}
			return reply
		}
		time.Sleep(40 * time.Millisecond)
	}
	return response{Error: "The desktop app did not respond. Install or reconnect ThiccPackets."}
}

func validDrive(message request) bool {
	link, err := url.Parse(message.URL)
	if err != nil || link.Scheme != "https" || (link.Host != "drive.google.com" && link.Host != "drive.usercontent.google.com") {
		return false
	}
	if len(message.ID) != 64 {
		return false
	}
	for _, character := range message.ID {
		if !strings.ContainsRune("0123456789abcdef", character) {
			return false
		}
	}
	return message.Bytes <= 9007199254740991
}

func driveSession(input io.Reader, output io.Writer, folder string) {
	status := filepath.Join(folder, "status.json")
	commands := filepath.Join(folder, "command.json")
	for counter := uint64(1); ; counter++ {
		update, err := readRequest(input)
		if err != nil || update.Type != "progress" || len(update.File) > 4096 || len(update.Ack) > 36 {
			return
		}
		if _, err := os.Stat(filepath.Join(folder, "closed")); err == nil {
			return
		}
		payload, err := json.Marshal(struct {
			Sequence uint64  `json:"sequence"`
			Update   request `json:"update"`
		}{counter, update})
		staged := filepath.Join(folder, "status.tmp")
		if err != nil || os.WriteFile(staged, payload, 0600) != nil || os.Rename(staged, status) != nil {
			return
		}
		reply := response{OK: true}
		if payload, err := os.ReadFile(commands); err == nil {
			_ = os.Remove(commands)
			if len(payload) > 1024 || json.Unmarshal(payload, &reply) != nil {
				return
			}
		}
		writeResponse(output, reply)
		if update.State == "complete" || update.State == "cancelled" || update.State == "interrupted" && !update.CanResume {
			// Keep the final snapshot until the desktop acknowledges it.
			for end := time.Now().Add(5 * time.Second); time.Now().Before(end); {
				if _, err := os.Stat(filepath.Join(folder, "done")); err == nil {
					return
				}
				time.Sleep(100 * time.Millisecond)
			}
			return
		}
	}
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
	if message.Type == "drive" {
		sent := false
		result := launch(message, func(folder string, reply response) {
			sent = true
			writeResponse(os.Stdout, reply)
			driveSession(os.Stdin, os.Stdout, folder)
		})
		if !sent {
			writeResponse(os.Stdout, result)
		}
		return
	}
	writeResponse(os.Stdout, launch(message, nil))
}
