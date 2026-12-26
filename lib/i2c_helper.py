"""I2C access for the plugin, Python standard library only.

Reads one JSON request per line, answers one JSON line each:
  {"id":1,"addr":118,"reg":208,"len":1}      -> {"id":1,"data":[97]}
  {"id":2,"addr":118,"reg":116,"data":[37]}  -> {"id":2,"data":[]}
"""
import fcntl
import json
import os
import sys

I2C_SLAVE = 0x0703


def main():
    fd = os.open(sys.argv[1], os.O_RDWR)
    for line in sys.stdin:
        req = json.loads(line)
        try:
            fcntl.ioctl(fd, I2C_SLAVE, req["addr"])
            if "data" in req:
                os.write(fd, bytes([req["reg"]] + req["data"]))
                data = []
            else:
                os.write(fd, bytes([req["reg"]]))
                data = list(os.read(fd, req["len"]))
            res = {"id": req["id"], "data": data}
        except OSError as err:
            res = {"id": req["id"], "error": err.strerror, "errno": err.errno}
        print(json.dumps(res), flush=True)


try:
    main()
except OSError as err:
    sys.exit("%s: %s" % (sys.argv[1], err.strerror))
