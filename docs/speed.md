# Speed measurement

ThiccPackets counts response payload bytes accepted by the transfer pipeline. It reports a rolling rate over approximately two seconds, with a configurable display interval of 250 to 5,000 ms. During startup the window grows as samples accumulate. During a stall the rate decays to zero. Segment joining and verification have separate statuses. Network framing, retransmissions, and browser or OS socket buffers can differ from the payload count.

| Unit | Bytes per second |
| --- | ---: |
| KB/s | 1,000 |
| MB/s | 1,000,000 |
| Kbps | 125 |
| Mbps | 125,000 |
| KiB/s | 1,024 |
| MiB/s | 1,048,576 |

ThiccPackets stores and enforces caps in bytes per second. The shared limiter grants small quanta in round-robin order among downloads with pending work. Each file can have a lower cap shared across its segments. A short credit window absorbs timer jitter. Changes take effect during active downloads. The cap applies to payload admitted by the app, so short bursts and previously buffered bytes may appear in OS network counters.

IDM documents byte-per-second reporting and a limiter applied to individual downloads. Its public docs do not specify the exact smoothing interval or whether every displayed `KB/s` value uses a decimal or binary divisor. IDM dynamically divides the largest remaining segment. ThiccPackets plans validated ranges and lets workers take pending ranges as they finish. Internet speed depends on the server, route and connection conditions.

In the prior Windows verification with Microsoft’s 8.43 GiB ISO, a configured 2,048 KiB/s limit measured 2,046 KiB/s. Short uncapped samples at eight and sixteen connections averaged 6.9 and 7.0 MiB/s.

One Windows comparison served the same 16 MiB file to ThiccPackets 0.3.0 and IDM 6.43.19 over loopback. The fixture attempted to send 512 KiB/s per HTTP connection. The clock ran from submission through file completion, including startup and finalization.

| Client | Whole-file average | Time | Peak overlapping responses | Range GETs |
| --- | ---: | ---: | ---: | ---: |
| ThiccPackets 0.3.0 | 3.15 MiB/s | 5.09 s | 8 | 24 |
| IDM 6.43.19 | 2.73 MiB/s | 5.87 s | 8 | 8 |

Both files matched the reference SHA-256. The configured IDM settings were left as found. The single loopback run measured elapsed throughput and request behavior. IDM’s display cadence, smoothing and rate-limit accuracy remain unmeasured.

[IDM speed units and troubleshooting](https://www.internetdownloadmanager.com/register/new_faq/functions8.html) ·
[IDM per-download limiter](https://www.internetdownloadmanager.com/register/new_faq/functions11.html) ·
[IDM segmentation](https://www.internetdownloadmanager.com/support/segmentation.html)
