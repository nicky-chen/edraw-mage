//! 架构模板：系统分层、经典分层、微服务、部署、云上架构。
//!
//! 架构图里方框是组件、圆柱是数据存储；虚线是注册、配置、同步这类辅助关系。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;

/// 架构模板的配色：灰阶。
const THEME: &str = "grayscale";

/// 一个组件。
fn component(text: &'static str) -> NodeSpec {
    n(Rectangle, text).sized(120.0, 44.0)
}

/// 一个数据存储。
fn store(text: &'static str) -> NodeSpec {
    n(Cylinder, text).sized(64.0, 84.0).soft()
}

/// 带标题的分区（可用区、子网、VPC）。
fn zone(title: &'static str, width: f64, height: f64) -> NodeSpec {
    n(Rectangle, title)
        .sized(width, height)
        .hollow()
        .dashed()
        .left()
        .top()
}

/// 电商系统架构：接入层、应用层、中间件、数据层四层，层间只画代表性的调用。
pub(super) fn arch_system() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let lanes = b.lanes(
        40.0,
        0.0,
        760.0,
        116.0,
        &["接入层", "应用层", "中间件", "数据层"],
    );
    let (access, application, middleware, data) = (lanes[0], lanes[1], lanes[2], lanes[3]);
    let web = b.put(n(Display, "网站前端").sized(130.0, 56.0), 170.0, access);
    let mobile = b.put(component("移动 App"), 420.0, access);
    let mini = b.put(component("小程序"), 670.0, access);
    let service = |text| n(Rectangle, text).sized(120.0, 44.0).deep();
    let order = b.put(service("订单服务"), 135.0, application);
    let goods = b.put(service("商品服务"), 325.0, application);
    let account = b.put(service("用户服务"), 515.0, application);
    let payment = b.put(service("支付服务"), 705.0, application);
    let queue = b.put(component("消息队列").soft(), 200.0, middleware);
    let cache = b.put(component("缓存").soft(), 440.0, middleware);
    let object = b.put(component("对象存储").soft(), 680.0, middleware);
    let orders = b.put(store("订单库"), 170.0, data);
    let sessions = b.put(store("会话库"), 440.0, data);
    let files = b.put(store("文件库"), 700.0, data);
    b.link(web, B, order, T, l(""));
    b.link(mobile, B, account, T, l(""));
    b.link(mini, B, goods, T, l(""));
    b.link(order, B, queue, T, l("下单事件"));
    b.link(goods, B, cache, T, l(""));
    b.link(payment, B, object, T, l("凭证"));
    b.link(queue, B, orders, T, l(""));
    b.link(cache, B, sessions, T, l(""));
    b.link(object, B, files, T, l(""));
    b
}

/// 分层架构：四层自上而下依赖，左边一条是横切关注点，右边是各层的职责说明。
pub(super) fn arch_layered() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    const LAYERS: [(&str, &str); 4] = [
        ("表现层", "只管展示与交互，不含业务规则"),
        ("应用层", "编排用例、开事务，不放核心逻辑"),
        ("领域层", "业务实体与规则，不依赖任何框架"),
        ("基础设施层", "数据库、消息、文件等外部实现"),
    ];
    let mut layers = Vec::new();
    for (index, (name, _)) in LAYERS.iter().enumerate() {
        let y = index as f64 * 92.0;
        layers.push(
            b.put(
                n(Rectangle, *name)
                    .sized(360.0, 62.0)
                    .paint(match index {
                        0 => Paint::Tint,
                        1 => Paint::Soft,
                        2 => Paint::Accent,
                        _ => Paint::Deep,
                    })
                    .bold()
                    .font(12.0),
                0.0,
                y,
            ),
        );
    }
    for pair in layers.windows(2) {
        b.link(pair[0], B, pair[1], T, l("依赖").both());
    }
    // 横切关注点：竖着写在各层左边
    let concern = b.put(
        n(Rectangle, "横切关注点：安全 · 日志 · 监控 · 配置")
            .sized(330.0, 40.0)
            .hollow()
            .dashed(),
        -262.0,
        138.0,
    );
    b.rotate(concern, 90.0);
    for (index, (_, note)) in LAYERS.iter().enumerate() {
        let text = b.text(
            250.0,
            index as f64 * 92.0 - 26.0,
            170.0,
            52.0,
            t(*note).left(),
        );
        b.link(layers[index], A, text, A, l("").straight().plain());
    }
    b
}

/// 微服务架构：客户端经网关进到各服务，每个服务自带数据库，注册与配置中心挂在网关两侧。
pub(super) fn arch_microservice() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let registry = b.put(
        n(Rectangle, "注册中心").sized(100.0, 40.0).soft(),
        100.0,
        0.0,
    );
    let web = b.put(n(Rectangle, "网页端").sized(96.0, 40.0), 305.0, 0.0);
    let mobile = b.put(n(Rectangle, "移动端").sized(96.0, 40.0), 410.0, 0.0);
    let config = b.put(
        n(Rectangle, "配置中心").sized(100.0, 40.0).soft(),
        715.0,
        0.0,
    );
    let gateway = b.put(
        n(Rectangle, "API 网关").sized(130.0, 46.0).deep(),
        357.0,
        104.0,
    );
    const SERVICES: [(&str, &str); 4] = [
        ("订单服务", "订单库"),
        ("商品服务", "商品库"),
        ("用户服务", "用户库"),
        ("支付服务", "支付库"),
    ];
    let mut services = Vec::new();
    for (index, (service, database)) in SERVICES.iter().enumerate() {
        let x = 100.0 + 205.0 * index as f64;
        let node = b.put(component(service), x, 214.0);
        let data = b.put(store(database), x, 326.0);
        b.link(gateway, B, node, T, l(""));
        b.link(node, B, data, T, l(""));
        services.push(node);
    }
    b.link(web, B, gateway, T, l(""));
    b.link(mobile, B, gateway, T, l(""));
    b.link(registry, R, gateway, L, l("").dash().plain());
    b.link(config, L, gateway, R, l("").dash().plain());
    // 服务间只画相邻的两个调用，线才不会从别的服务身上压过去
    b.link(services[0], R, services[1], L, l("查库存").dash());
    b.link(services[2], R, services[3], L, l("创建支付单").dash());
    b
}

/// 部署架构：用户经 CDN、负载均衡进到两个可用区，主库在 A 区、只读副本在 B 区。
pub(super) fn arch_deploy() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    // 入口链路自上而下一列；只有末端（负载均衡）要再往下连
    let [_, _, balancer] = b.vflow(
        0.0,
        39.0,
        68.0,
        [
            n(Ellipse, "用户").sized(110.0, 62.0).soft(),
            n(Cloud, "CDN").sized(110.0, 64.0).tint(),
            n(Hexagon, "负载均衡").sized(110.0, 60.0).deep(),
        ],
    );
    let zone_a = b.put_at(zone("可用区 A", 610.0, 180.0), 115.0, 10.0);
    let zone_b = b.put_at(zone("可用区 B", 610.0, 180.0), 115.0, 230.0);
    let server = |text| n(Rectangle, text).sized(100.0, 40.0);
    let web1 = b.put(server("Web 1"), 180.0, 82.0);
    let web2 = b.put(server("Web 2"), 180.0, 150.0);
    let app1 = b.put(server("App 1"), 350.0, 82.0);
    let app2 = b.put(server("App 2"), 350.0, 150.0);
    let primary = b.put(n(Cylinder, "主库").sized(64.0, 96.0).deep(), 560.0, 116.0);
    let web3 = b.put(server("Web 3"), 180.0, 302.0);
    let app3 = b.put(server("App 3"), 350.0, 302.0);
    let replica = b.put(
        n(Cylinder, "只读副本").sized(64.0, 96.0).soft(),
        560.0,
        336.0,
    );
    for (host, instances) in [
        (zone_a, vec![web1, web2, app1, app2, primary]),
        (zone_b, vec![web3, app3, replica]),
    ] {
        use crate::engine::diagram_parts::PartRole;
        let series = crate::engine::model::new_id();
        b.part(host, &series, PartRole::Host, None);
        for node in instances {
            b.part(node, &series, PartRole::Instance, None);
        }
    }
    b.link(balancer, R, web1, L, l(""));
    b.link(balancer, R, web3, L, l(""));
    b.link(web1, R, app1, L, l(""));
    b.link(web2, R, app2, L, l(""));
    b.link(web3, R, app3, L, l(""));
    b.link(app1, R, primary, L, l("读写"));
    b.link(app2, R, primary, L, l(""));
    b.link(app3, R, replica, L, l("只读"));
    b.link(primary, B, replica, T, l("主从同步").dash());
    b.move_to_back(zone_b);
    b.move_to_back(zone_a);
    b
}

/// 云上架构：VPC 里分公有子网和私有子网，外面是用户与 DNS。
pub(super) fn arch_cloud() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let dns = b.put(n(Rectangle, "DNS 解析").sized(96.0, 40.0).soft(), 0.0, 30.0);
    let user = b.put(n(Ellipse, "用户").sized(96.0, 60.0).deep(), 0.0, 160.0);
    let vpc = b.put_at(zone("虚拟私有网络 VPC", 570.0, 400.0), 160.0, 0.0);
    let public = b.put_at(
        zone("公有子网", 520.0, 130.0).paint(Paint::Tint),
        185.0,
        30.0,
    );
    let private = b.put_at(
        zone("私有子网", 520.0, 200.0).paint(Paint::Soft),
        185.0,
        180.0,
    );
    let balancer = b.put(
        n(Rectangle, "负载均衡").sized(110.0, 44.0).deep(),
        255.0,
        122.0,
    );
    let nat = b.put(component("NAT 网关").soft(), 445.0, 122.0);
    let bastion = b.put(component("堡垒机").soft(), 635.0, 122.0);
    let app_a = b.put(component("应用服务器 A"), 255.0, 262.0);
    let app_b = b.put(component("应用服务器 B"), 445.0, 262.0);
    let database = b.put(store("数据库").deep(), 255.0, 330.0);
    let cache = b.put(store("缓存").sized(56.0, 72.0), 445.0, 332.0);
    let bucket = b.put(store("对象存储").sized(56.0, 72.0), 635.0, 332.0);
    b.link(user, T, dns, B, l("解析域名").dash());
    b.link(user, R, balancer, L, l("HTTPS"));
    b.link(balancer, B, app_a, T, l(""));
    b.link(balancer, B, app_b, T, l(""));
    b.link(bastion, B, app_b, T, l("运维登录").dash());
    b.link(nat, B, app_b, T, l("出站流量").dash());
    b.link(app_a, B, database, T, l(""));
    b.link(app_b, B, cache, T, l(""));
    b.link(app_b, R, bucket, L, l("静态资源"));
    b.move_to_back(private);
    b.move_to_back(public);
    b.move_to_back(vpc);
    b
}
