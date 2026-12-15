"""One loopback WebSocket, with the downstream leg limited to 96 KiB/s."""
import socket
import sys
import threading
import time


def copy(source, target, rate=None):
    try:
        while data := source.recv(4096):
            target.sendall(data)
            if rate:
                time.sleep(len(data) / rate)
    except OSError:
        pass
    finally:
        for stream in (source, target):
            try:
                stream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


with socket.socket() as listener, socket.socket() as node:
    listener.bind(("127.0.0.1", 0))
    listener.listen()
    print(listener.getsockname()[1], flush=True)
    client, _ = listener.accept()
    with client:
        node.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 65536)
        node.setsockopt(socket.IPPROTO_TCP, socket.TCP_MAXSEG, 1400)
        node.connect(("127.0.0.1", int(sys.argv[1])))
        threading.Thread(target=copy, args=(client, node), daemon=True).start()
        copy(node, client, 96 * 1024)
