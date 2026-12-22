//! 网络图模板：办公网络拓扑、安全区域、数据中心分层、无线覆盖。
//!
//! 设备使用对应的内置符号，防火墙用盾牌，连线不带箭头。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;
use crate::engine::{diagram_parts::PartRole, model::new_id};

/// 网络图模板的配色：紫罗兰。
const THEME: &str = "violet";

/// 网络连线。
fn wire() -> LineSpec {
    l("").plain()
}

/// 一台设备。
fn device(kind: crate::engine::model::ShapeKind, text: &'static str) -> NodeSpec {
    n(kind, text).sized(110.0, if kind == ServerRack { 66. } else { 40. })
}

/// 防火墙。
fn firewall() -> NodeSpec {
    n(Shield, "防火墙").sized(58.0, 70.0).strong()
}

/// 办公网络拓扑：互联网 → 防火墙 → 核心交换机 → 接入设备。
pub(super) fn net_topology() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let internet = b.put(n(Cloud, "互联网").sized(150.0, 74.0).tint(), 0.0, 0.0);
    let gate = b.put(firewall(), 0.0, 126.0);
    let core = b.put(
        n(NetworkSwitch, "核心交换机").sized(130.0, 44.0).deep(),
        0.0,
        212.0,
    );
    b.link(internet, B, gate, T, wire());
    b.link(gate, B, core, T, wire());
    b.tree_from(
        core,
        Dir::Down,
        [
            branch(
                device(NetworkSwitch, "接入交换机 A"),
                [
                    leaf(n(Workstation, "办公电脑").sized(110.0, 52.0)),
                    leaf(device(Rectangle, "网络打印机")),
                ],
            ),
            branch(
                device(NetworkSwitch, "接入交换机 B"),
                [
                    leaf(device(Rectangle, "IP 电话")),
                    leaf(n(Cylinder, "文件服务器").sized(64.0, 84.0).soft()),
                ],
            ),
            branch(
                device(Rectangle, "无线控制器"),
                [
                    leaf(n(WirelessAp, "AP-1").sized(48.0, 48.0).soft()),
                    leaf(n(WirelessAp, "AP-2").sized(48.0, 48.0).soft()),
                ],
            ),
        ],
        spacing(12.0, 28.0),
        wire(),
    );
    b
}

/// 网络安全区域：互联网、DMZ、内网三块分区，中间各隔一道防火墙。
pub(super) fn net_security() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let security = new_id();
    let mut zone = |title, x| {
        let frame = b.put_at(
            n(Rectangle, title)
                .sized(190.0, 300.0)
                .tint()
                .stroke(Paint::Accent)
                .left()
                .top(),
            x,
            0.0,
        );
        b.part(frame, &security, PartRole::Zone, None);
    };
    zone("互联网", 0.0);
    zone("DMZ 区", 280.0);
    zone("内网区", 560.0);
    let gate_out = b.put(firewall(), 235.0, 150.0);
    let gate_in = b.put(firewall(), 515.0, 150.0);
    let outside = |text| n(Ellipse, text).sized(130.0, 46.0).soft();
    let customer = b.put(outside("外部用户"), 95.0, 70.0);
    let partner = b.put(outside("合作伙伴"), 95.0, 230.0);
    let web = b.put(device(ServerRack, "Web 服务器"), 375.0, 70.0);
    let mail = b.put(device(NetworkRouter, "邮件网关"), 375.0, 150.0);
    let dns = b.put(device(ServerRack, "DNS 服务器"), 375.0, 230.0);
    let desk = b.put(device(Workstation, "办公终端"), 655.0, 70.0);
    let app = b.put(device(ServerRack, "应用服务器"), 655.0, 150.0);
    let data = b.put(n(Cylinder, "业务库").sized(64.0, 84.0).soft(), 655.0, 236.0);
    b.link(customer, R, gate_out, L, wire());
    b.link(partner, R, gate_out, L, wire());
    b.link(gate_out, R, web, L, wire());
    b.link(gate_out, R, mail, L, wire());
    b.link(gate_out, R, dns, L, wire());
    b.link(web, R, gate_in, L, wire());
    b.link(gate_in, R, desk, L, wire());
    b.link(gate_in, R, app, L, wire());
    b.link(app, B, data, T, wire());
    b
}

/// 数据中心网络：出口层、核心层、汇聚层、接入层四条泳道，下层双上联到上层。
pub(super) fn net_datacenter() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let lanes = b.lanes(
        40.0,
        0.0,
        760.0,
        108.0,
        &["出口层", "核心层", "汇聚层", "接入层"],
    );
    let (edge, core, aggregate, access) = (lanes[0], lanes[1], lanes[2], lanes[3]);
    let router = b.put(device(NetworkRouter, "出口路由器"), 230.0, edge);
    let balancer = b.put(device(Rectangle, "负载均衡"), 590.0, edge);
    let core_a = b.put(
        n(NetworkSwitch, "核心交换机 A").sized(130.0, 44.0).deep(),
        300.0,
        core,
    );
    let core_b = b.put(
        n(NetworkSwitch, "核心交换机 B").sized(130.0, 44.0).deep(),
        540.0,
        core,
    );
    let aggregate_a = b.put(device(NetworkSwitch, "汇聚交换机 A"), 300.0, aggregate);
    let aggregate_b = b.put(device(NetworkSwitch, "汇聚交换机 B"), 540.0, aggregate);
    let access_1 = b.put(device(NetworkSwitch, "接入交换机 01"), 170.0, access);
    let access_2 = b.put(device(NetworkSwitch, "接入交换机 02"), 420.0, access);
    let access_3 = b.put(device(NetworkSwitch, "接入交换机 03"), 670.0, access);
    b.link(access_1, T, aggregate_a, B, wire());
    b.link(access_2, T, aggregate_a, B, wire());
    b.link(access_2, T, aggregate_b, B, wire());
    b.link(access_3, T, aggregate_b, B, wire());
    b.link(aggregate_a, T, core_a, B, wire());
    b.link(aggregate_a, T, core_b, B, wire());
    b.link(aggregate_b, T, core_a, B, wire());
    b.link(aggregate_b, T, core_b, B, wire());
    b.link(core_a, T, router, B, wire());
    b.link(core_b, T, balancer, B, wire());
    b
}

/// 无线网络覆盖：一层办公区里布了四个 AP，虚线椭圆是各自的覆盖范围，右侧是控制器和交换机。
pub(super) fn net_wireless() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    // 四个 AP 一字排开，交换机在它们下方的正中：连线呈扇形散开，互不遮挡
    const COVERAGE: [(f64, &str); 4] = [
        (125.0, "AP-1"),
        (238.0, "AP-2"),
        (352.0, "AP-3"),
        (465.0, "AP-4"),
    ];
    let mut access_points = Vec::new();
    for (x, name) in COVERAGE {
        // 覆盖范围是标注：空心、虚线，压在平面图上
        let coverage = b.put(
            n(Ellipse, "")
                .sized(250.0, 180.0)
                .hollow()
                .dashed()
                .stroke(Paint::Accent),
            x,
            150.0,
        );
        let ap = b.put(n(WirelessAp, name).sized(52.0, 52.0).strong(), x, 150.0);
        let series = new_id();
        b.part(coverage, &series, PartRole::Coverage, None);
        b.part(ap, &series, PartRole::AccessPoint, None);
        access_points.push(ap);
    }
    let switch = b.put(
        n(NetworkSwitch, "POE 交换机").sized(130.0, 44.0).soft(),
        295.0,
        330.0,
    );
    let controller = b.put(
        n(Rectangle, "无线控制器").sized(130.0, 44.0).deep(),
        715.0,
        330.0,
    );
    b.link(controller, L, switch, R, wire());
    for ap in &access_points {
        b.link(switch, A, *ap, A, wire().straight());
    }
    // 平面图的框最后画，再压到最底层当底板
    let floor = b.put_at(
        n(Rectangle, "三层办公区")
            .sized(590.0, 430.0)
            .hollow()
            .stroke(Paint::Deep)
            .left()
            .top(),
        0.0,
        0.0,
    );
    b.move_to_back(floor);
    b
}
