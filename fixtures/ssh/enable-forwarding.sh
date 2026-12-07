#!/usr/bin/with-contenv bash
# linuxserver/openssh-server disables TCP forwarding by default; DVT's SSH tunnel test needs it.
sed -i 's/^AllowTcpForwarding.*/AllowTcpForwarding yes/' /config/sshd/sshd_config
grep -q '^AllowTcpForwarding' /config/sshd/sshd_config || echo 'AllowTcpForwarding yes' >> /config/sshd/sshd_config
