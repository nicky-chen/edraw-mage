use super::*;
use crate::engine::{gantt, model::Document, templates, timeline};
fn doc(key: &str) -> Document {
    templates::document_of(key).unwrap()
}
fn by_name<'a>(page: &'a Page, name: &str) -> &'a Element {
    page.elements.iter().find(|e| title(e) == name).unwrap()
}
fn round_trip(doc: &mut Document, ids: &[String], action: Action) -> Document {
    let original = doc.clone();
    let preview = preview(&doc.pages[0], ids, &action).unwrap();
    let change = plan(&doc.pages[0], ids, &action).unwrap().0;
    assert!(!preview.boxes.is_empty());
    assert_eq!(original, *doc);
    change.apply(doc).unwrap();
    let saved = serde_json::to_string(doc).unwrap();
    let loaded = serde_json::from_str::<Document>(&saved).unwrap();
    change.invert().apply(doc).unwrap();
    assert_eq!(original, *doc);
    loaded
}
#[test]
fn conditional_exits_trace_and_splice() {
    let mut d = doc("order");
    let p = &d.pages[0];
    let gateway = by_name(p, "库存充足？");
    let id = gateway.base().id.clone();
    let routes = info(p, &[gateway], false, "flowchart").unwrap();
    let branches: Vec<_> = routes.paths.iter().filter(|r| !r.incoming).collect();
    assert_eq!(branches.len(), 2);
    assert!(!branches[0].lines.contains(&branches[1].lines[0]));
    let line = branches[0].lines[0].clone();
    let old = p.elements.len();
    let forked = round_trip(
        &mut d,
        &[id],
        Action::Fork {
            yes: "OK".into(),
            no: "Retry".into(),
        },
    );
    assert_eq!(forked.pages[0].elements.len(), old + 4);
    for name in ["OK", "Retry"] {
        assert!(matches!(
            by_name(&forked.pages[0], name),
            Element::Connector(_)
        ));
    }
    let spliced = round_trip(
        &mut d,
        &[line],
        Action::Splice {
            title: "Review".into(),
        },
    );
    assert_eq!(spliced.pages[0].elements.len(), old + 2);
    assert!(
        by_name(&spliced.pages[0], "在线支付").base().y > by_name(&d.pages[0], "在线支付").base().y
    );
    let mut arrows = doc("common_timeline");
    let first = by_name(&arrows.pages[0], "规划").base().id.clone();
    let result = round_trip(
        &mut arrows,
        &[first],
        Action::Chain {
            title: "Test".into(),
        },
    );
    assert_eq!(
        by_name(&result.pages[0], "Test").base().x,
        by_name(&arrows.pages[0], "交付").base().x
    );
}

#[test]
fn reparent_is_ordered_and_cycle_safe() {
    let mut d = doc("mind_tree");
    let p = &d.pages[0];
    let child = by_name(p, "注册登录");
    let new_parent = by_name(p, "协同办公");
    let ids = [child.base().id.clone()];
    let at = Point::new(new_parent.base().x + 1., center(new_parent.base()).y);
    let parent_id = new_parent.base().id.clone();
    assert!(plan(
        p,
        &[by_name(p, "账号体系").base().id.clone()],
        &Action::Parent {
            at: center(child.base()),
            down: true
        }
    )
    .is_none());
    let result = round_trip(&mut d, &ids, Action::Parent { at, down: true });
    let page = &result.pages[0];
    assert!(Tree::of(page, false).children[parent_id.as_str()].contains(&ids[0].as_str()));
    assert!(by_name(page, "注册登录").base().x < by_name(page, "文档协作").base().x);
    assert_eq!(
        by_name(page, "数据导出").base().x,
        by_name(&d.pages[0], "数据导出").base().x
    );
}

#[test]
fn host_and_coverage_track_identity() {
    let mut d = doc("arch_deploy");
    let instance = by_name(&d.pages[0], "Web 1").base().id.clone();
    let host = by_name(&d.pages[0], "可用区 B");
    let at = center(host.base());
    let moved = round_trip(&mut d, &[instance], Action::Place { at });
    let p = &moved.pages[0];
    assert_eq!(
        part(by_name(p, "Web 1")).unwrap().series,
        part(by_name(p, "可用区 B")).unwrap().series
    );
    let mut wireless = doc("net_wireless");
    let ap = by_name(&wireless.pages[0], "AP-1");
    let c = center(ap.base());
    let ids = [ap.base().id.clone()];
    let grown = round_trip(
        &mut wireless,
        &ids,
        Action::Radius {
            at: Point::new(c.x + 195., c.y),
        },
    );
    let e = grown.pages[0]
        .elements
        .iter()
        .find(|e| role(e) == Some(Role::Coverage))
        .unwrap();
    assert!(center(e.base()).dist(c) < 1e-6);
    assert_eq!(e.base().width, 390.);
    let security = doc("net_security");
    let p = &security.pages[0];
    let traces = info(p, &[by_name(p, "Web 服务器")], false, "network").unwrap();
    assert_eq!(traces.crossing.len(), 8);
}
#[test]
fn rack_rejects_occupied_slot_and_protection() {
    let mut d = doc("net_datacenter");
    let mut result = round_trip(
        &mut d,
        &[],
        Action::Symbol {
            role: Role::Rack,
            at: Point::new(910., 200.),
        },
    );
    let page = &result.pages[0];
    let rack = page
        .elements
        .iter()
        .find(|e| role(e) == Some(Role::Rack))
        .unwrap();
    let at = slots(page, rack)[1].0.center();
    let ids = [by_name(page, "核心交换机 A").base().id.clone()];
    let mut next = round_trip(&mut result, &ids, Action::Place { at });
    let p = &mut next.pages[0];
    let ids = [by_name(p, "核心交换机 B").base().id.clone()];
    assert!(plan(p, &ids, &Action::Place { at }).is_none());
    let rack = p
        .elements
        .iter_mut()
        .find(|e| role(e) == Some(Role::Rack))
        .unwrap();
    base_mut(rack).locked = true;
    assert!(plan(
        p,
        &ids,
        &Action::Place {
            at: Point::new(at.x, at.y + 42.)
        }
    )
    .is_none());
}

#[test]
fn insert_every_timeline_preserves_existing_ids_and_dates() {
    for name in [
        "common_timeline",
        "timeline_h_arrow",
        "timeline_h_step",
        "timeline_h_dot",
        "timeline_h_pin",
        "timeline_h_icon",
        "timeline_h_photo",
        "timeline_h_range",
        "timeline_v_dot",
        "timeline_v_pin",
        "timeline_v_icon",
        "timeline_v_photo",
    ] {
        let mut d = doc(name);
        let p = &d.pages[0];
        let field = p
            .elements
            .iter()
            .find(|e| {
                e.base()
                    .timeline
                    .as_ref()
                    .is_some_and(|f| f.index == 1 && f.role == timeline::TimelineRole::Date)
            })
            .unwrap();
        let rows = timeline::selection(p, &[field]).unwrap().rows;
        let ids = [field.base().id.clone()];
        if name == "timeline_h_range" {
            let (a, b) = info(p, &[field], false, "common").unwrap().dates.unwrap();
            for end in [true, false] {
                let shifted = round_trip(
                    &mut d,
                    &ids,
                    Action::Date {
                        at: a.lerp(b, 0.5),
                        end,
                    },
                );
                let page = &shifted.pages[0];
                let data =
                    timeline::selection(page, &[ports::find_element(page, &ids[0]).unwrap()])
                        .unwrap();
                assert_ne!(
                    data.rows[1 + usize::from(end)].date,
                    rows[1 + usize::from(end)].date
                );
            }
        }
        let next = round_trip(
            &mut d,
            &ids,
            Action::Event {
                title: "Added".into(),
            },
        );
        let page = &next.pages[0];
        assert!(d.pages[0]
            .elements
            .iter()
            .all(|e| ports::find_element(page, &e.base().id).is_some()));
        let data =
            timeline::selection(page, &[ports::find_element(page, &ids[0]).unwrap()]).unwrap();
        assert_eq!(data.rows.len(), rows.len() + 1, "{name}");
        assert_eq!(data.rows[2].event, "Added");
        assert_eq!(data.rows[3].event, rows[2].event);
        let mut blocked = d.pages[0].clone();
        let last = blocked
            .elements
            .iter_mut()
            .find(|e| e.base().timeline.is_some())
            .unwrap();
        base_mut(last).protection.x = true;
        assert!(plan(
            &blocked,
            &ids,
            &Action::Event {
                title: "Denied".into()
            }
        )
        .is_none());
    }
}

#[test]
fn structured_shapes_keep_relationships_and_add_rows() {
    let mut d = doc("order");
    for role_kind in [Role::Class, Role::Entity, Role::Lifeline] {
        let mut added = round_trip(
            &mut d,
            &[],
            Action::Symbol {
                role: role_kind,
                at: Point::new(900., 400.),
            },
        );
        let p = &added.pages[0];
        let items = &p.elements[d.pages[0].elements.len()..];
        let copy = ops::clone_elements(p, items, 0., 0.);
        for e in &copy {
            if let Element::Connector(c) = e {
                let (a, b) = ends(c).unwrap();
                for k in [a, b] {
                    assert!(copy.iter().any(|e| e.base().id == k));
                }
            }
        }
        if role_kind != Role::Lifeline {
            let id = items[0].base().id.clone();
            let details = round_trip(
                &mut added,
                &[id],
                Action::Field {
                    title: "FK region : int".into(),
                },
            );
            assert_eq!(
                role(by_name(&details.pages[0], "FK region : int")),
                Some(Role::Field)
            );
        }
    }
}
#[test]
fn forecasts_do_not_mutate_successors() {
    let mut d = doc("chart_gantt");
    let ids: Vec<_> = d.pages[0]
        .elements
        .iter()
        .filter(|e| matches!(e,Element::Shape(s) if s.task.is_some()))
        .map(|e| e.base().id.clone())
        .collect();
    let step = gantt::TaskAction::Plan {
        plan: gantt::TaskPlan {
            predecessors: vec![ids[1].clone()],
            ..Default::default()
        },
        cascade: false,
    };
    gantt::edit(&d.pages[0], &ids[..1], step)
        .unwrap()
        .apply(&mut d)
        .unwrap();
    let before = d.clone();
    let p = &d.pages[0];
    let preview = info(
        p,
        &[ports::find_element(p, &ids[1]).unwrap()],
        true,
        "charts",
    )
    .unwrap();
    assert_eq!(preview.cascade.len(), 1);
    assert_eq!(before, d);
}

#[test]
fn pin_flips_with_its_text_and_dates_and_matrix_displays_both_relations() {
    use timeline::TimelineRole;
    for name in ["timeline_h_pin", "timeline_v_pin"] {
        let mut d = doc(name);
        let before = &d.pages[0];
        let position = |p: &Page, role: TimelineRole| {
            center(
                p.elements
                    .iter()
                    .find(|el| {
                        el.base()
                            .timeline
                            .as_ref()
                            .is_some_and(|f| f.index == 0 && f.role == role)
                    })
                    .unwrap()
                    .base(),
            )
        };
        let origin = position(before, TimelineRole::Marker);
        let pin = position(before, TimelineRole::Pin);
        let id = by_name(before, "项目启动").base().id.clone();
        let flipped = round_trip(
            &mut d,
            &[id],
            Action::Callout {
                at: origin.sub(pin.sub(origin).scale(1.4)),
            },
        );
        let page = &flipped.pages[0];
        let new = position(page, TimelineRole::Pin);
        assert!(new.sub(origin).dot(pin.sub(origin)) < 0.);
        assert!(
            new.sub(origin)
                .dot(position(page, TimelineRole::Date).sub(origin))
                < 0.
        );
        assert!(
            new.sub(origin)
                .dot(position(page, TimelineRole::Event).sub(origin))
                > 0.
        );
        assert!(position(page, TimelineRole::Leader).dist(new.lerp(origin, 0.5)) < 1e-5);
    }
    let d = doc("org_matrix");
    let p = &d.pages[0];
    let dot = p
        .elements
        .iter()
        .find(|e| role(e) == Some(Role::MatrixMember))
        .unwrap();
    let paths = info(p, &[dot], false, "org").unwrap().paths;
    assert_eq!(paths.len(), 2);
    assert_ne!(paths[0].collaboration, paths[1].collaboration);
}

#[test]
fn adding_a_leaf_changes_only_its_own_brace() {
    use crate::engine::branches::{insert, BranchAction};
    let mut d = doc("mind_brace");
    let p = &d.pages[0];
    let original = d.clone();
    let leaf = by_name(p, "智能决策");
    let key = edges(p)
        .find(|(_, _, to)| *to == leaf.base().id)
        .unwrap()
        .1
        .to_owned();
    let Element::Shape(brace) = ports::find_element(p, &key).unwrap() else {
        unreachable!()
    };
    let (change, new_id) = insert(
        p,
        &templates::workspace("mind_brace").unwrap(),
        brace,
        BranchAction::Child,
    )
    .unwrap();
    let height = brace.base.height;
    assert_eq!(change.elements.len(), 3);
    change.apply(&mut d).unwrap();
    let p = &d.pages[0];
    let new = ports::find_element(p, &new_id).unwrap();
    assert!(matches!(new, Element::Shape(s) if s.shape==ShapeKind::Rectangle));
    assert!(ports::find_element(p, &key).unwrap().base().height > height);
    change.invert().apply(&mut d).unwrap();
    assert_eq!(d, original);
}

#[test]
fn retry_cues_end_at_the_original_path() {
    for (key, name, count) in [("signup", "验证码正确？", 2), ("release", "验证通过？", 3)]
    {
        let d = doc(key);
        let page = &d.pages[0];
        let cue = info(page, &[by_name(page, name)], false, "flowchart").unwrap();
        assert_eq!(cue.retry_lines.len(), count);
        let success = cue.paths.iter().find(|p| p.label == "是").unwrap();
        assert!(!cue.retry_lines.contains(&success.lines[0]));
    }
    let d = doc("leave");
    let page = &d.pages[0];
    let cue = info(page, &[by_name(page, "部门经理审批")], false, "flowchart").unwrap();
    assert!(cue.paths.iter().any(|p| p.label == "批准" && !p.incoming));
    assert!(cue.paths.iter().any(|p| p.label == "退回" && !p.incoming));
}

#[test]
fn move_interval_preserves_duration_and_rejects_crossing() {
    let mut d = doc("timeline_h_range");
    let page = &d.pages[0];
    let source = by_name(page, "2026-02-01");
    let (a, b) = info(page, &[source], false, "common")
        .unwrap()
        .dates
        .unwrap();
    let ids = [source.base().id.clone()];
    assert!(plan(page, &ids, &Action::Range { at: a.lerp(b, 2.) }).is_none());
    let new = round_trip(
        &mut d,
        &ids,
        Action::Range {
            at: a.lerp(b, 0.75),
        },
    );
    let page = &new.pages[0];
    let rows = timeline::selection(page, &[ports::find_element(page, &ids[0]).unwrap()])
        .unwrap()
        .rows;
    assert_eq!(rows[1].date, "2026-02-08");
    assert_eq!(rows[2].date, "2026-03-08");
}
#[test]
fn arrow_reversal_keeps_identity_and_inserts_in_new_direction() {
    let mut d = doc("timeline_h_arrow");
    let ids = [by_name(&d.pages[0], "项目启动").base().id.clone()];
    let ghost = preview(&d.pages[0], &ids, &Action::ReverseTimeline).unwrap();
    assert!(ghost
        .outlines
        .iter()
        .any(|(_, transform)| transform.contains("rotate(270 ")));
    let mut reversed = round_trip(&mut d, &ids, Action::ReverseTimeline);
    let p = &reversed.pages[0];
    assert_eq!(by_name(p, "项目启动").base().id, ids[0]);
    assert!(center(by_name(p, "项目启动").base()).x > center(by_name(p, "持续运营").base()).x);
    let next = round_trip(
        &mut reversed,
        &ids,
        Action::Event {
            title: "Extra".into(),
        },
    );
    let x = |s| center(by_name(&next.pages[0], s).base()).x;
    assert!(x("项目启动") > x("Extra") && x("Extra") > x("原型验证"));
}
#[test]
fn both_sides_of_spine_accept_new_categories_and_causes() {
    let mut d = doc("common_fishbone");
    let ids = [by_name(&d.pages[0], "交期延误").base().id.clone()];
    for above in [true, false] {
        let mut next = round_trip(
            &mut d,
            &ids,
            Action::AddCategory {
                above,
                title: "Extra".into(),
                cause: "Example".into(),
            },
        );
        let page = &next.pages[0];
        let heading = by_name(page, "Extra");
        let head = by_name(page, "交期延误");
        assert_eq!(center(heading.base()).y < center(head.base()).y, above);
        assert_ne!(
            part(heading).unwrap().series,
            part(by_name(page, "人员")).unwrap().series
        );
        let change = super::super::diagram_parts::add_cause(
            page,
            std::slice::from_ref(&heading.base().id),
            "Cause",
        )
        .unwrap();
        change.apply(&mut next).unwrap();
        assert_eq!(title(by_name(&next.pages[0], "Cause")), "Cause");
    }
}

#[test]
fn outline_levels_keep_each_topic_unique_and_clear_of_neighbors() {
    for template in [
        "mind_tree",
        "mind_plan",
        "mind_logic",
        "mind_brace",
        "mind_brainstorm",
        "org_company",
        "org_project",
        "org_matrix",
        "org_dept",
    ] {
        let ws = templates::workspace(template).unwrap();
        let mut d = doc(template);
        let rows = crate::engine::tree::outline(&d.pages[0], &ws).unwrap();
        let before = d.clone();
        let ids: std::collections::HashSet<_> = rows.iter().map(|r| &r.id).collect();
        assert_eq!(ids.len(), rows.len());
        assert_eq!(
            ids.len(),
            d.pages[0]
                .elements
                .iter()
                .filter(|e| matches!(e, Element::Shape(_)))
                .count()
        );
        for row in &rows {
            for (promote, target) in [(true, &row.outdent), (false, &row.indent)] {
                let Some(target) = target else {
                    continue;
                };
                assert!(!matches!(
                    template,
                    "org_project" | "org_matrix" | "org_dept"
                ));
                let change = outline_level(&d.pages[0], &ws, &row.id, target, promote).unwrap();
                change.apply(&mut d).unwrap();
                let page = &d.pages[0];
                let after = crate::engine::tree::outline(page, &ws).unwrap();
                let changed = after.iter().find(|r| r.id == row.id).unwrap();
                assert_eq!(changed.parent.as_ref(), Some(target));
                assert_eq!(
                    changed.depth,
                    if promote {
                        row.depth - 1
                    } else {
                        row.depth + 1
                    }
                );
                assert_eq!(
                    after
                        .iter()
                        .map(|r| &r.id)
                        .collect::<std::collections::HashSet<_>>(),
                    ids
                );
                let shapes: Vec<_> = page
                    .elements
                    .iter()
                    .filter(|e| matches!(e, Element::Shape(_)))
                    .collect();
                for (i, a) in shapes.iter().enumerate() {
                    for b in &shapes[i + 1..] {
                        let (a_box, b_box) = (bounds(a.base()), bounds(b.base()));
                        if a_box.min_x < b_box.max_x - 0.01
                            && a_box.max_x > b_box.min_x + 0.01
                            && a_box.min_y < b_box.max_y - 0.01
                            && a_box.max_y > b_box.min_y + 0.01
                        {
                            panic!("{template}: {} / {}", title(a), title(b));
                        }
                    }
                }
                change.invert().apply(&mut d).unwrap();
                assert_eq!(d, before);
            }
        }
    }
}

#[test]
fn outline_rejects_stale_and_locked_targets() {
    let mut d = doc("mind_tree");
    let p = &mut d.pages[0];
    let ws = templates::workspace("mind_tree").unwrap();
    let source = by_name(p, "权限管理").base().id.clone();
    let target = by_name(p, "注册登录").base().id.clone();
    assert!(outline_level(p, &ws, &source, &target, false).is_some());
    assert!(outline_level(p, &ws, &source, &by_name(p, "任务看板").base().id, false).is_none());
    base_mut(
        p.elements
            .iter_mut()
            .find(|e| e.base().id == target)
            .unwrap(),
    )
    .locked = true;
    assert!(outline_level(p, &ws, &source, &target, false).is_none());
}

#[test]
fn branch_patterns_preview_commit_and_restore_all_map_templates() {
    use BranchPattern::*;
    for template in [
        "mind_tree",
        "mind_plan",
        "mind_brace",
        "mind_brainstorm",
        "mind_logic",
    ] {
        let original = doc(template);
        let page = &original.pages[0];
        let tree = Tree::of(page, false);
        for &source in tree.children.keys() {
            let members = tree.related(source, TreeScope::Branch);
            let ids = [source.to_string()];
            let mut current = original.clone();
            for pattern in [Fishbone, Timeline, Matrix, TreeTable, Right, Brace, Down] {
                let action = Action::BranchLayout {
                    id: source.to_string(),
                    pattern,
                };
                let before = current.clone();
                let drawing = preview(&current.pages[0], &ids, &action).unwrap();
                assert_eq!(current, before);
                let change = plan(&current.pages[0], &ids, &action).unwrap().0;
                change.apply(&mut current).unwrap();
                let after = &current.pages[0];
                assert_eq!(after.elements.len(), page.elements.len());
                let mut rectangles = vec![];
                for (index, (a, b)) in page.elements.iter().zip(&after.elements).enumerate() {
                    assert_eq!(title(a), title(b));
                    assert_eq!(a.base().id, b.base().id);
                    if let Element::Connector(line) = a {
                        let Element::Connector(edited) = b else {
                            panic!()
                        };
                        assert_eq!(ends(line), ends(edited));
                        if !ends(line).is_some_and(|(from, to)| {
                            members.contains(from) && members.contains(to)
                        }) {
                            assert_eq!(a, b);
                        }
                    } else if !members.contains(a.base().id.as_str()) {
                        assert_eq!(a, b);
                    } else {
                        let area = bounds(b.base());
                        if before.pages[0].elements[index] != *b {
                            assert!(drawing.boxes.iter().any(|(r, _)| *r == area));
                        }
                        for other in &rectangles {
                            assert!(!area.intersects(*other), "{template} {pattern:?}");
                        }
                        rectangles.push(area);
                    }
                }
                let mut reverse = current.clone();
                change.invert().apply(&mut reverse).unwrap();
                assert_eq!(reverse, before);
            }
            let serialized = serde_json::to_string(&current).unwrap();
            let mut reopened: Document = serde_json::from_str(&serialized).unwrap();
            let reset = Action::BranchLayout {
                id: source.to_string(),
                pattern: Reset,
            };
            plan(&reopened.pages[0], &ids, &reset)
                .unwrap()
                .0
                .apply(&mut reopened)
                .unwrap();
            assert_eq!(original, reopened, "{template}");
        }
    }
}

#[test]
fn branch_reset_preserves_later_text_and_respects_protection() {
    let mut d = doc("mind_tree");
    let p = &mut d.pages[0];
    let id = by_name(p, "账号体系").base().id.clone();
    let child = by_name(p, "注册登录").base().id.clone();
    let action = |pattern| Action::BranchLayout {
        id: id.clone(),
        pattern,
    };
    let ids = [id.clone()];
    let index = p
        .elements
        .iter()
        .position(|e| e.base().id == child)
        .unwrap();
    base_mut(&mut p.elements[index]).locked = true;
    assert!(plan(p, &ids, &action(BranchPattern::Matrix)).is_none());
    base_mut(&mut p.elements[index]).locked = false;
    assert!(plan(p, &[child], &action(BranchPattern::Matrix)).is_none());
    plan(p, &ids, &action(BranchPattern::Fishbone))
        .unwrap()
        .0
        .apply(&mut d)
        .unwrap();
    let p = &mut d.pages[0];
    let Element::Shape(s) = &mut p.elements[index] else {
        panic!()
    };
    s.text.as_mut().unwrap().content = "统一登录".into();
    plan(p, &ids, &action(BranchPattern::Reset))
        .unwrap()
        .0
        .apply(&mut d)
        .unwrap();
    assert_eq!(title(&d.pages[0].elements[index]), "统一登录");
}

#[test]
fn whole_page_copies_renew_series_without_a_host_shape() {
    for key in [
        "signup",
        "org_matrix",
        "alarm",
        "common_funnel",
        "common_list",
    ] {
        let mut d = doc(key);
        let series = |page: &Page| {
            page.elements
                .iter()
                .filter_map(|e| {
                    let Element::Shape(s) = e else { return None };
                    Some(s.part.as_ref()?.series.clone())
                })
                .collect::<Vec<_>>()
        };
        let original = series(&d.pages[0]);
        assert!(!original.is_empty());
        let copy = ops::duplicate_page(&d, &d.pages[0], "copy", 1);
        copy.apply(&mut d).unwrap();
        let copied = series(&d.pages[1]);
        assert_eq!(original.len(), copied.len());
        for (i, id) in copied.iter().enumerate() {
            assert!(!original.contains(id));
            for (j, other) in copied.iter().enumerate() {
                assert_eq!(id == other, original[i] == original[j]);
            }
        }
        copy.invert().apply(&mut d).unwrap();
        assert_eq!(series(&d.pages[0]), original);
    }
}
